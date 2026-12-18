"use strict";

const vscode = require("vscode");
const https = require("https");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { TRUSTED_COMMANDS, statusView } = require("./lib");
const {
  parseAntigravityUsage,
  parseClaudeUsage,
  parseCodexUsage,
  parseCreditExpiries,
} = require("./quota");

function request(hostname, pathname, headers, payload) {
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const requestHeaders =
    body === undefined
      ? headers
      : {
          ...headers,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        };

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        method: body === undefined ? "GET" : "POST",
        hostname,
        path: pathname,
        headers: requestHeaders,
      },
      (res) => {
        res.setEncoding("utf8");
        let text = "";
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("error", reject);
        res.on("aborted", () => reject(new Error("response aborted")));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
      },
    );
    req.on("error", reject);
    req.setTimeout(15000, () => req.destroy(new Error("timeout")));
    req.end(body);
  });
}

// Claude Code's OAuth client and beta header are part of its wire protocol.
const CLAUDE_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const CLAUDE_BETA = "oauth-2025-04-20";
const KEYCHAIN_SERVICE = "Claude Code-credentials";

function keychain(...args) {
  return new Promise((resolve, reject) => {
    execFile("security", args, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

function parseClaudeRecord(raw) {
  const document = JSON.parse(raw);
  return { document, tokens: document.claudeAiOauth || document };
}

async function readClaudeCredentials() {
  const file = path.join(os.homedir(), ".claude", ".credentials.json");
  try {
    const { tokens } = parseClaudeRecord(fs.readFileSync(file, "utf8"));
    if (tokens.accessToken) return { file, tokens };
  } catch {
    /* Claude Code can store its credentials in the macOS Keychain instead. */
  }

  if (process.platform !== "darwin") return null;
  try {
    const find = ["find-generic-password", "-s", KEYCHAIN_SERVICE];
    const attributes = await keychain(...find).catch(() => "");
    const matched = /"acct"<blob>="([^"]*)"/.exec(attributes);
    const secretArgs = [...find];
    if (matched) secretArgs.push("-a", matched[1]);
    secretArgs.push("-w");
    const secret = await keychain(...secretArgs);
    const { tokens } = parseClaudeRecord(secret);
    if (!tokens.accessToken) return null;
    return { account: matched?.[1] || os.userInfo().username, tokens };
  } catch {
    return null;
  }
}

function replaceClaudeFile(target, json) {
  const mode = fs.statSync(target).mode & 0o777;
  const staging = fs.mkdtempSync(path.join(path.dirname(target), ".quota-refresh-"));
  const next = path.join(staging, "credentials");
  try {
    fs.writeFileSync(next, json, { flag: "wx", mode: 0o600 });
    fs.chmodSync(next, mode);
    fs.renameSync(next, target);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function persistClaudeTokens(credentials, updated) {
  const { file, account, tokens } = credentials;
  try {
    const target = file ? fs.realpathSync(file) : null;
    const raw = target
      ? fs.readFileSync(target, "utf8")
      : await keychain("find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w");
    const { document, tokens: current } = parseClaudeRecord(raw);
    // Claude Code or the user may have switched credentials during the exchange.
    if (current.accessToken !== tokens.accessToken || current.refreshToken !== tokens.refreshToken)
      return;
    Object.assign(current, updated);
    const json = JSON.stringify(document);
    if (target) {
      replaceClaudeFile(target, json);
    } else {
      await keychain(
        "add-generic-password",
        "-U",
        "-a",
        account,
        "-s",
        KEYCHAIN_SERVICE,
        "-w",
        json,
      );
    }
  } catch {
    /* The new access token is still valid for this probe if persistence fails. */
  }
}

async function exchangeClaudeToken(credentials) {
  const res = await request(
    "platform.claude.com",
    "/v1/oauth/token",
    { "anthropic-beta": CLAUDE_BETA },
    {
      grant_type: "refresh_token",
      refresh_token: credentials.tokens.refreshToken,
      client_id: CLAUDE_CLIENT_ID,
    },
  );
  if (res.status !== 200) throw new Error(`refresh HTTP ${res.status}`);
  const reply = JSON.parse(res.body);
  if (!reply.access_token) throw new Error("refresh: no access_token in response");
  await persistClaudeTokens(credentials, {
    accessToken: reply.access_token,
    refreshToken: reply.refresh_token || credentials.tokens.refreshToken,
    expiresAt: Date.now() + (reply.expires_in || 5 * 3600) * 1000,
  });
  return reply.access_token;
}

function createClaudeFetcher() {
  const exchanges = new Map();

  return async function fetchClaude() {
    const credentials = await readClaudeCredentials();
    if (!credentials) return { kind: "error", error: "no Claude credentials found" };

    const { accessToken, refreshToken, expiresAt } = credentials.tokens;
    let token = accessToken;
    let refreshFailed = false;
    if (typeof expiresAt === "number" && expiresAt - Date.now() <= 10 * 60000) {
      if (refreshToken) {
        if (!exchanges.has(refreshToken)) {
          exchanges.set(
            refreshToken,
            exchangeClaudeToken(credentials).finally(() => exchanges.delete(refreshToken)),
          );
        }
        try {
          token = await exchanges.get(refreshToken);
        } catch {
          refreshFailed = true;
        }
      } else {
        refreshFailed = true;
      }
    }

    const res = await request(
      "api.anthropic.com",
      "/v1/messages",
      {
        "anthropic-version": "2023-06-01",
        "anthropic-beta": CLAUDE_BETA,
        authorization: `Bearer ${token}`,
      },
      {
        model: "claude-haiku-4-5-20251001",
        max_tokens: 1,
        messages: [{ role: "user", content: "." }],
      },
    );
    return parseClaudeUsage(res.headers, res.status, refreshFailed, Date.now());
  };
}

function accountFromJwt(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8"));
    return payload["https://api.openai.com/auth"]?.chatgpt_account_id || payload.account_id || null;
  } catch {
    return null;
  }
}

function readCodexAuth() {
  try {
    const file = path.join(os.homedir(), ".codex", "auth.json");
    const document = JSON.parse(fs.readFileSync(file, "utf8"));
    const tokens = document.tokens || document;
    const access = tokens.access_token;
    const account = tokens.account_id || document.account_id || accountFromJwt(tokens.id_token);
    return access ? { access, account } : null;
  } catch {
    return null;
  }
}

function createCodexFetcher() {
  let cache;

  function fetchCreditExpiries(account, balance, headers, now) {
    if (cache?.account === account && cache.balance === balance && now < cache.until) {
      return cache.promise;
    }
    const entry = { account, balance, until: now + 3600000 };
    entry.promise = (async () => {
      try {
        const res = await request(
          "chatgpt.com",
          "/backend-api/wham/rate-limit-reset-credits",
          headers,
        );
        if (res.status !== 200) throw new Error("Credit details unavailable");
        const upcoming = parseCreditExpiries(JSON.parse(res.body), now);
        const total = upcoming.reduce((sum, expiry) => sum + expiry.count, 0);
        if (total > balance) {
          // Credit balance changed mid-refresh; retry on the next poll instead of backing off.
          entry.until = now;
          return [];
        }
        if (upcoming.length > 0) {
          entry.until = Math.min(entry.until, upcoming[0].at);
        }
        return upcoming;
      } catch {
        entry.until = now + 5 * 60000;
        return [];
      }
    })();
    cache = entry;
    return entry.promise;
  }

  return async function fetchCodex() {
    const auth = readCodexAuth();
    if (!auth) return { kind: "error", error: "no Codex credentials found" };

    const headers = { authorization: `Bearer ${auth.access}` };
    if (auth.account) headers["chatgpt-account-id"] = auth.account;

    const res = await request("chatgpt.com", "/backend-api/wham/usage", headers);
    let usage;
    try {
      usage = JSON.parse(res.body);
    } catch {
      return { kind: "error", error: `bad response (HTTP ${res.status})` };
    }

    const reading = parseCodexUsage(usage, res.status, Date.now());
    if (reading.kind === "weekly" && reading.credits && reading.credits.available > 0) {
      const expiries = await fetchCreditExpiries(
        auth.account || auth.access,
        reading.credits.available,
        headers,
        reading.observedAt,
      );
      return { ...reading, credits: { available: reading.credits.available, expiries } };
    }
    if (reading.kind !== "error") {
      cache = undefined;
    }
    return reading;
  };
}

function expandHome(filePath) {
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function defaultAgyPaths() {
  const home = os.homedir();
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return [
      path.join(localAppData, "agy", "bin", "agy.exe"),
      path.join(home, ".gemini", "bin", "agy.exe"),
      path.join(home, ".local", "bin", "agy.exe"),
    ];
  }
  return [
    path.join(home, ".local", "bin", "agy"),
    path.join(home, ".gemini", "bin", "agy"),
    "/usr/local/bin/agy",
    "/opt/homebrew/bin/agy",
    "/usr/bin/agy",
  ];
}

function runAgy(binary) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      BROWSER: "false",
      NO_COLOR: "1",
    };
    execFile(
      binary,
      ["usage", "--json"],
      {
        cwd: os.tmpdir(),
        env,
        timeout: 20000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

function classifyAgyError(err, explicit) {
  if (err.code === "ENOENT") {
    return explicit
      ? "agy CLI not found at configured path"
      : "agy CLI not found — install Antigravity CLI or set agyPath";
  }
  if (err.killed || err.code === "ETIMEDOUT") return "agy usage timed out";
  const text = `${err.stderr || ""}\n${err.stdout || ""}\n${err.message || ""}`.toLowerCase();
  if (/unknown command|unknown flag/.test(text)) return "update agy CLI to v1.5.22 or later";
  if (/keyring|keychain/.test(text)) return "OS keyring locked — unlock keyring or run agy login";
  if (/api key|gemini_api_key/.test(text)) return "unavailable with Gemini API key auth";
  if (/not signed in|authentication required|unauthenticated|sign in|login/.test(text)) {
    return "not signed in — run agy login or open Antigravity";
  }
  const code = typeof err.code === "number" ? ` (exit ${err.code})` : "";
  return `agy usage failed${code}`;
}

function createAntigravityFetcher() {
  let detected = null;
  let inflight = null;

  async function invoke(configuredPath) {
    if (configuredPath) {
      return runAgy(expandHome(configuredPath));
    }

    const candidates = [...new Set([detected, "agy", ...defaultAgyPaths()].filter(Boolean))];
    let firstNotFound = null;
    for (const candidate of candidates) {
      if (candidate !== "agy" && !fs.existsSync(candidate)) continue;
      try {
        const stdout = await runAgy(candidate);
        detected = candidate === "agy" ? null : candidate;
        return stdout;
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
        if (!firstNotFound) firstNotFound = err;
      }
    }

    detected = null;
    throw firstNotFound || Object.assign(new Error("spawn agy ENOENT"), { code: "ENOENT" });
  }

  return function fetchAntigravity(cfg) {
    const raw = cfg.get("agyPath");
    const key = typeof raw === "string" ? raw.trim() : "";
    if (inflight?.key === key) return inflight.promise;

    async function load() {
      try {
        const stdout = await invoke(key);
        let body;
        try {
          body = JSON.parse(String(stdout || "").trim());
        } catch {
          return { kind: "error", error: "bad response from agy usage" };
        }
        return parseAntigravityUsage(body, Date.now());
      } catch (err) {
        return { kind: "error", error: classifyAgyError(err, Boolean(key)) };
      }
    }

    const promise = load().finally(() => {
      if (inflight?.promise === promise) inflight = null;
    });
    inflight = { key, promise };
    return promise;
  };
}

function createTooltip(markdown) {
  const tooltip = new vscode.MarkdownString(markdown);
  tooltip.isTrusted = { enabledCommands: TRUSTED_COMMANDS };
  tooltip.supportThemeIcons = true;
  return tooltip;
}

const PROVIDERS = [
  {
    name: "Antigravity",
    showSetting: "showAntigravity",
    priority: 101,
    createFetcher: createAntigravityFetcher,
  },
  { name: "Claude", showSetting: "showClaude", priority: 100, createFetcher: createClaudeFetcher },
  { name: "Codex", showSetting: "showCodex", priority: 99, createFetcher: createCodexFetcher },
];

function activate(context) {
  const providers = PROVIDERS.map(({ name, showSetting, priority, createFetcher }) => {
    const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, priority);
    item.text = "…";
    context.subscriptions.push(item);
    return {
      name,
      showSetting,
      item,
      fetch: createFetcher(),
      applied: 0,
      sample: null,
      options: null,
      snapshot: undefined,
    };
  });

  let poll = 0;
  let timer;
  let disposed = false;

  function readOptions(cfg) {
    return { paceTolerance: cfg.get("paceTolerance"), fiveFloor: cfg.get("fiveFloor") };
  }

  function render(entry) {
    const { name, item, sample, options, snapshot } = entry;
    const kind = vscode.window.activeColorTheme.kind;
    const light =
      kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
    const view = statusView(name, sample, { ...options, light }, snapshot);
    entry.snapshot = view.snapshot;
    item.text = view.text;
    item.color = new vscode.ThemeColor(view.color);
    if (view.tooltip != null) {
      item.tooltip = createTooltip(view.tooltip);
      item.accessibilityInformation = view.label ? { label: view.label } : undefined;
    }
  }

  function refresh(targets = providers) {
    const generation = ++poll;
    const cfg = vscode.workspace.getConfiguration("usageQuotaBar");
    return Promise.all(
      targets.map(async (entry) => {
        if (!cfg.get(entry.showSetting)) {
          entry.applied = generation;
          entry.sample = null;
          entry.item.hide();
          return;
        }
        entry.item.show();
        let sample;
        try {
          sample = await entry.fetch(cfg);
        } catch (error) {
          sample = { kind: "error", error: error.message };
        }
        if (disposed || generation < entry.applied) return;
        const current = vscode.workspace.getConfiguration("usageQuotaBar");
        if (!current.get(entry.showSetting)) return;
        entry.applied = generation;
        entry.sample = sample;
        entry.options = readOptions(current);
        render(entry);
      }),
    );
  }

  function openSettings() {
    const query = context.extension?.id ? `@ext:${context.extension.id}` : "usageQuotaBar";
    return vscode.commands.executeCommand("workbench.action.openSettings", query);
  }

  function schedule() {
    clearInterval(timer);
    const seconds = vscode.workspace.getConfiguration("usageQuotaBar").get("refreshSeconds");
    const intervalSeconds = Number.isFinite(seconds) ? Math.max(15, seconds) : 60;
    timer = setInterval(refresh, intervalSeconds * 1000);
  }

  function handleConfigurationChange(event) {
    if (!event.affectsConfiguration("usageQuotaBar")) return;
    const cfg = vscode.workspace.getConfiguration("usageQuotaBar");

    const displayChanged =
      event.affectsConfiguration("usageQuotaBar.paceTolerance") ||
      event.affectsConfiguration("usageQuotaBar.fiveFloor");
    if (displayChanged) {
      const options = readOptions(cfg);
      for (const entry of providers) {
        if (cfg.get(entry.showSetting) && entry.sample) {
          entry.options = options;
          render(entry);
        }
      }
    }

    if (event.affectsConfiguration("usageQuotaBar.refreshSeconds")) {
      schedule();
    }

    const targets = [];
    for (const entry of providers) {
      const showChanged = event.affectsConfiguration(`usageQuotaBar.${entry.showSetting}`);
      const agyPathChanged =
        entry.name === "Antigravity" && event.affectsConfiguration("usageQuotaBar.agyPath");
      if (showChanged || agyPathChanged) {
        targets.push(entry);
      }
    }
    return targets.length > 0 ? refresh(targets) : Promise.resolve();
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("usageQuotaBar.refresh", () => refresh()),
    vscode.commands.registerCommand("usageQuotaBar.openSettings", openSettings),
    vscode.window.onDidChangeActiveColorTheme(() => {
      for (const entry of providers) {
        if (entry.sample) render(entry);
      }
    }),
    vscode.workspace.onDidChangeConfiguration(handleConfigurationChange),
    {
      dispose() {
        disposed = true;
        clearInterval(timer);
      },
    },
  );

  schedule();
  refresh();
}

module.exports = { activate };
