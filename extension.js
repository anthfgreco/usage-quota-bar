"use strict";

const vscode = require("vscode");
const https = require("https");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { TRUSTED_COMMANDS, statusView } = require("./lib");
const { parseAntigravityUsage, parseClaudeUsage, parseCodexUsage, parseCreditExpiries, accountFromJwt } = require("./quota");

function request(hostname, pathname, headers, payload) {
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  if (body !== undefined) {
    headers = { ...headers, "content-type": "application/json", "content-length": Buffer.byteLength(body) };
  }
  return new Promise((resolve, reject) => {
    const req = https.request({ method: body === undefined ? "GET" : "POST", hostname, path: pathname, headers }, res => {
      let text = "";
      res.on("data", chunk => { text += chunk; });
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("response aborted")));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
    });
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
    execFile("security", args, (err, stdout) => err ? reject(err) : resolve(stdout));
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
  } catch { /* Claude Code can store its credentials in the macOS Keychain instead. */ }
  if (process.platform !== "darwin") return null;
  try {
    const find = ["find-generic-password", "-s", KEYCHAIN_SERVICE];
    const attributes = await keychain(...find).catch(() => "");
    const matched = /"acct"<blob>="([^"]*)"/.exec(attributes);
    const secret = await keychain(...find, ...(matched ? ["-a", matched[1]] : []), "-w");
    const { tokens } = parseClaudeRecord(secret);
    return tokens.accessToken ? { account: matched?.[1] || os.userInfo().username, tokens } : null;
  } catch { return null; }
}

function replaceClaudeFile(file, target, raw, json) {
  const mode = fs.statSync(target).mode & 0o777;
  const staging = fs.mkdtempSync(path.join(path.dirname(target), ".quota-refresh-"));
  const next = path.join(staging, "credentials");
  try {
    fs.writeFileSync(next, json, { flag: "wx", mode: 0o600 });
    fs.chmodSync(next, mode);
    if (fs.realpathSync(file) === target && fs.readFileSync(target, "utf8") === raw) {
      fs.renameSync(next, target);
    }
  } finally {
    fs.rmSync(next, { force: true });
    fs.rmdirSync(staging);
  }
}

async function persistClaudeTokens(credentials, updated) {
  const { file, account, tokens } = credentials;
  try {
    const target = file && fs.realpathSync(file);
    const raw = file ? fs.readFileSync(target, "utf8") :
      await keychain("find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w");
    const { document, tokens: current } = parseClaudeRecord(raw);
    // Claude Code or the user may have switched credentials during the exchange.
    if (current.accessToken !== tokens.accessToken || current.refreshToken !== tokens.refreshToken) return;
    Object.assign(current, updated);
    const json = JSON.stringify(document);
    if (file) replaceClaudeFile(file, target, raw, json);
    else await keychain("add-generic-password", "-U", "-a", account, "-s", KEYCHAIN_SERVICE, "-w", json);
  } catch { /* The new access token is still valid for this probe if persistence fails. */ }
}

async function exchangeClaudeToken(credentials) {
  const res = await request("platform.claude.com", "/v1/oauth/token", { "anthropic-beta": CLAUDE_BETA }, {
    grant_type: "refresh_token", refresh_token: credentials.tokens.refreshToken, client_id: CLAUDE_CLIENT_ID,
  });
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
    if (!credentials) return { error: "no Claude credentials found" };
    const { accessToken, refreshToken, expiresAt } = credentials.tokens;
    let token = accessToken;
    let refreshFailed = false;
    if (typeof expiresAt === "number" && expiresAt - Date.now() <= 10 * 60000) {
      if (refreshToken) {
        if (!exchanges.has(refreshToken)) {
          exchanges.set(refreshToken, exchangeClaudeToken(credentials).finally(() => exchanges.delete(refreshToken)));
        }
        try { token = await exchanges.get(refreshToken); }
        catch { refreshFailed = true; }
      } else refreshFailed = true;
    }
    const res = await request("api.anthropic.com", "/v1/messages", {
      "anthropic-version": "2023-06-01", "anthropic-beta": CLAUDE_BETA, authorization: `Bearer ${token}`,
    }, { model: "claude-haiku-4-5-20251001", max_tokens: 1, messages: [{ role: "user", content: "." }] });
    return parseClaudeUsage(res.headers, res.status, refreshFailed, Date.now());
  };
}

function readCodexAuth() {
  try {
    const file = path.join(os.homedir(), ".codex", "auth.json");
    const document = JSON.parse(fs.readFileSync(file, "utf8"));
    const tokens = document.tokens || document;
    const access = tokens.access_token || document.access_token;
    const account = tokens.account_id || document.account_id || document.accountId || accountFromJwt(tokens.id_token);
    if (access) return { access, account };
    return null;
  } catch { return null; }
}

function createCodexFetcher() {
  let cache;
  function creditExpiries(account, balance, headers, now) {
    if (cache?.account === account && cache.balance === balance && now < cache.until) return cache.promise;
    const entry = { account, balance, until: now + 3600000 };
    entry.promise = request("chatgpt.com", "/backend-api/wham/rate-limit-reset-credits", headers).then(res => {
      if (res.status !== 200) throw new Error("Credit details unavailable");
      const upcoming = parseCreditExpiries(JSON.parse(res.body), now);
      if (upcoming.reduce((sum, expiry) => sum + expiry.count, 0) > balance) {
        throw new Error("Credit balance changed during refresh");
      }
      if (upcoming.length) entry.until = Math.min(entry.until, upcoming[0].at);
      return upcoming;
    }).catch(() => {
      entry.until = now + 5 * 60000;
      return [];
    });
    cache = entry;
    return entry.promise;
  }

  return async function fetchCodex() {
    const auth = readCodexAuth();
    if (!auth) return { error: "no Codex credentials found" };
    const headers = { authorization: `Bearer ${auth.access}` };
    if (auth.account) headers["chatgpt-account-id"] = auth.account;
    const res = await request("chatgpt.com", "/backend-api/wham/usage", headers);
    let usage;
    try { usage = JSON.parse(res.body); }
    catch { return { error: `bad response (HTTP ${res.status})` }; }
    const data = parseCodexUsage(usage, res.status, Date.now());
    if (data.weekly && data.resets > 0) {
      data.creditExpiries = await creditExpiries(auth.account || auth.access, data.resets, headers, data.observedAt);
    } else if (!data.error) cache = undefined;
    return data;
  };
}

function expandHome(filePath) {
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) return path.join(os.homedir(), filePath.slice(2));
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
    const env = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true", BROWSER: "false", NO_COLOR: "1" };
    execFile(binary, ["usage", "--json"], {
      cwd: os.tmpdir(),
      env,
      timeout: 20000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else {
        resolve(stdout);
      }
    });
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
    const explicit = Boolean(configuredPath);
    const primary = explicit ? expandHome(configuredPath) : (detected || "agy");
    try {
      return await runAgy(primary);
    } catch (err) {
      if (explicit || err.code !== "ENOENT") throw err;
      detected = null;
      const tried = new Set([primary]);
      for (const candidate of defaultAgyPaths()) {
        if (tried.has(candidate) || !fs.existsSync(candidate)) continue;
        try {
          const out = await runAgy(candidate);
          detected = candidate;
          return out;
        } catch (fallbackErr) {
          if (fallbackErr.code !== "ENOENT") throw fallbackErr;
        }
      }
      throw err;
    }
  }

  return function fetchAntigravity(cfg) {
    const raw = cfg?.get?.("agyPath");
    const key = typeof raw === "string" ? raw.trim() : "";
    if (inflight?.key === key) return inflight.promise;
    const promise = invoke(key)
      .then(stdout => {
        let body;
        try { body = JSON.parse(String(stdout || "").trim()); }
        catch { return { error: "bad response from agy usage" }; }
        return parseAntigravityUsage(body, Date.now());
      })
      .catch(err => ({ error: classifyAgyError(err, Boolean(key)) }))
      .finally(() => { if (inflight?.promise === promise) inflight = null; });
    inflight = { key, promise };
    return promise;
  };
}

function createTooltip(view) {
  if (!view.markdown) return view.tooltip;
  const tooltip = new vscode.MarkdownString(view.tooltip);
  tooltip.isTrusted = { enabledCommands: TRUSTED_COMMANDS };
  tooltip.supportThemeIcons = true;
  return tooltip;
}

function activate(context) {
  function provider(name, priority, fetch) {
    const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, priority);
    item.text = "…";
    context.subscriptions.push(item);
    return { name, item, fetch, applied: 0 };
  }
  const providers = [
    provider("Antigravity", 101, createAntigravityFetcher()),
    provider("Claude", 100, createClaudeFetcher()),
    provider("Codex", 99, createCodexFetcher()),
  ];
  let poll = 0;
  let timer;
  let disposed = false;

  function readOptions(cfg) {
    return { tol: cfg.get("paceTolerance"), fiveFloor: cfg.get("fiveFloor") };
  }

  function render(provider) {
    const { name, item, sample, options, snapshot } = provider;
    const kind = vscode.window.activeColorTheme.kind;
    const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
    const view = statusView(name, sample, { ...options, light }, snapshot);
    provider.snapshot = view.snapshot;
    item.text = view.text;
    item.color = new vscode.ThemeColor(view.color);
    if (view.tooltip != null) {
      item.tooltip = createTooltip(view);
      item.accessibilityInformation = view.label ? { label: view.label } : undefined;
    }
  }

  function refresh() {
    const generation = ++poll;
    const cfg = vscode.workspace.getConfiguration("usageQuotaBar");
    return Promise.all(providers.map(async provider => {
      if (!cfg.get(`show${provider.name}`)) {
        provider.applied = generation;
        provider.sample = null;
        provider.item.hide();
        return;
      }
      provider.item.show();
      let sample;
      try { sample = await provider.fetch(cfg); }
      catch (error) { sample = { error: error.message }; }
      if (disposed || generation < provider.applied) return;
      const current = vscode.workspace.getConfiguration("usageQuotaBar");
      if (!current.get(`show${provider.name}`)) return;
      provider.applied = generation;
      provider.sample = sample;
      provider.options = readOptions(current);
      render(provider);
    }));
  }

  function openSettings() {
    const query = context.extension?.id ? `@ext:${context.extension.id}` : "usageQuotaBar";
    return vscode.commands.executeCommand("workbench.action.openSettings", query);
  }

  function schedule() {
    clearInterval(timer);
    const seconds = vscode.workspace.getConfiguration("usageQuotaBar").get("refreshSeconds");
    timer = setInterval(refresh, Math.max(15, seconds) * 1000);
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("usageQuotaBar.refresh", refresh),
    vscode.commands.registerCommand("usageQuotaBar.openSettings", openSettings),
    vscode.window.onDidChangeActiveColorTheme(() => {
      for (const provider of providers) if (provider.sample?.weekly) render(provider);
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration("usageQuotaBar")) {
        const cfg = vscode.workspace.getConfiguration("usageQuotaBar");
        const options = readOptions(cfg);
        for (const provider of providers) {
          if (cfg.get(`show${provider.name}`) && provider.sample) {
            provider.options = options;
            render(provider);
          }
        }
        schedule();
        return refresh();
      }
    }),
    { dispose() { disposed = true; clearInterval(timer); } },
  );
  schedule();
  refresh();
}

module.exports = { activate };
