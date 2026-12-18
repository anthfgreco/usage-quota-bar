"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const manifest = require("../package.json");

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function setupHost(t, settings, respond, onExec) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-quota-test-"));
  const previousLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = path.join(home, "AppData", "Local");
  const subscriptions = [];
  const items = [];
  const firstPaint = deferred();
  const commands = new Map();
  const requests = [];
  const execs = [];
  const executed = [];
  let onTheme, onConfig;
  const fireConfig = keys => onConfig({
    affectsConfiguration: section => section === "usageQuotaBar" || keys.some(key => section === "usageQuotaBar." + key),
  });
  const vscode = {
    window: {
      activeColorTheme: { kind: 2 },
      onDidChangeActiveColorTheme(callback) { onTheme = callback; return { dispose() {} }; },
      createStatusBarItem() {
        const item = {
          visible: false, writes: 0,
          show() { this.visible = true; },
          hide() { this.visible = false; },
          dispose() { this.visible = false; },
          get tooltip() { return this.value; },
          set tooltip(value) { this.value = value; this.writes++; firstPaint.resolve(); },
        };
        items.push(item);
        return item;
      },
    },
    workspace: {
      getConfiguration(section) {
        return {
          get(key) { return settings[key] ?? manifest.contributes.configuration.properties[section + "." + key].default; },
        };
      },
      onDidChangeConfiguration(callback) { onConfig = callback; return { dispose() {} }; },
    },
    commands: {
      registerCommand(id, callback) { commands.set(id, callback); return { dispose() { commands.delete(id); } }; },
      executeCommand(id, ...args) {
        executed.push({ id, args });
        if (commands.has(id)) return commands.get(id)(...args);
      },
    },
    StatusBarAlignment: { Right: 2 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    MarkdownString: class { constructor(value) { this.value = value; } },
    ThemeColor: class { constructor(id) { this.id = id; } },
  };
  const https = {
    request(options, onResponse) {
      const request = new EventEmitter();
      let body = "";
      request.setTimeout = () => request;
      request.write = part => { body += part; };
      request.end = async part => {
        const call = { ...options, body: body + (part ?? "") };
        requests.push(call);
        try {
          const { status = 200, headers = {}, data = {} } = await respond(call);
          const response = Readable.from([JSON.stringify(data)]);
          response.statusCode = status;
          response.headers = headers;
          onResponse(response);
        } catch (error) { request.emit("error", error); }
      };
      return request;
    },
  };
  const replacements = {
    vscode, https, os: { ...os, homedir: () => home },
    child_process: {
      execFile(program, args, optionsOrCb, maybeCb) {
        const options = typeof optionsOrCb === "function" ? {} : optionsOrCb;
        const callback = typeof optionsOrCb === "function" ? optionsOrCb : maybeCb;
        const call = { program, args, options };
        execs.push(call);
        if (!onExec) return callback(new Error("No fixture CLI"));
        Promise.resolve(onExec(call)).then(
          result => callback(null, result?.stdout ?? "", result?.stderr ?? ""),
          err => callback(err, err?.stdout ?? "", err?.stderr ?? ""),
        );
      },
    },
  };
  const originalLoad = Module._load;
  const entry = require.resolve("../extension");
  let extension;
  try {
    Module._load = function (id, ...args) {
      return replacements[id.replace(/^node:/, "")] ?? originalLoad.call(this, id, ...args);
    };
    delete require.cache[entry];
    extension = require(entry);
  } finally { Module._load = originalLoad; }
  const dispose = () => {
    for (const disposable of subscriptions.splice(0)) disposable.dispose();
    extension.deactivate?.();
  };
  t.after(() => {
    dispose();
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocalAppData;
    fs.rmSync(home, { force: true, recursive: true });
  });
  return {
    home, requests, execs, executed, dispose,
    start() { extension.activate({ subscriptions, extension: { id: "anthfgreco.usage-quota-bar" } }); return firstPaint.promise; },
    item(name) { return items.find(item => item.text.includes(name)); },
    command(id, ...args) { return commands.get(id)(...args); },
    refresh() { return commands.get("usageQuotaBar.refresh")(); },
    theme(kind) { vscode.window.activeColorTheme.kind = kind; onTheme(vscode.window.activeColorTheme); },
    configure(values) {
      Object.assign(settings, values);
      return fireConfig(Object.keys(values));
    },
    credential(file, record) {
      const target = path.join(home, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(record));
      return target;
    },
  };
}

const usagePath = "/backend-api/wham/usage";
const creditsPath = "/backend-api/wham/rate-limit-reset-credits";

function weekly(used, credits, reset = 302400) {
  return {
    rate_limit: { primary_window: { used_percent: used, reset_after_seconds: reset } },
    rate_limit_reset_credits: { available_count: credits },
  };
}

test("Codex polls share credit details until the account, balance or nearest deadline changes", { timeout: 5000 }, async t => {
  let now = new Date(2026, 6, 13, 12).getTime();
  t.mock.method(Date, "now", () => now);
  let balance = 4, status = 200;
  let expires = [now + 45000, now + 9 * 86400000];
  const detailEntered = deferred(), detailReady = deferred();
  const host = setupHost(t, { showAntigravity: false, showClaude: false }, async req => {
    if (req.path === usagePath) return { data: weekly(50, balance) };
    if (req.path !== creditsPath) throw Error("Unexpected URL");
    detailEntered.resolve();
    await detailReady.promise;
    return { status, data: { credits: expires.map(at => ({ status: "available", expires_at: new Date(at).toISOString() })) } };
  });
  const useAccount = id => host.credential(".codex/auth.json", { tokens: { access_token: "sample", account_id: id } });
  const reads = () => host.requests.filter(req => req.path === creditsPath).length;
  useAccount("first");
  const initial = host.start();
  await detailEntered.promise;
  const overlapping = host.refresh();
  detailReady.resolve();
  await Promise.all([initial, overlapping]);
  const item = host.item("Codex");
  const creditRows = () => (item.tooltip.value.match(/^○/gm) || []).length;
  assert.equal(reads(), 1);
  assert.ok(host.requests.every(req => req.headers.authorization === "Bearer sample" && req.headers["chatgpt-account-id"] === "first"));
  assert.equal(creditRows(), 2, "two known deadlines for a four-credit balance");
  assert.match(item.tooltip.value, /4 reset credits/);

  now += 45001;
  await host.refresh();
  assert.equal(reads(), 2);
  assert.equal(creditRows(), 1);

  useAccount("second");
  status = 503;
  await host.refresh();
  assert.equal(reads(), 3);
  assert.equal(creditRows(), 0, "details from the previous account must never leak into the hover");
  assert.match(item.tooltip.value, /4 reset credits/);
  await host.refresh();
  assert.equal(reads(), 3, "a failing details service has a retry backoff");

  status = 200;
  balance = 2;
  expires = [now + 3 * 86400000];
  await host.refresh();
  assert.equal(reads(), 4);
  assert.equal(creditRows(), 1);
  now += 3600001;
  await host.refresh();
  assert.equal(reads(), 5, "a distant deadline is rechecked hourly");
  balance = 0;
  await host.refresh();
  assert.equal(reads(), 5);
  assert.equal(creditRows(), 0);
  balance = 2;
  await host.refresh();
  assert.equal(reads(), 6, "newly acquired credits need a fresh schedule");
});

test("weekly hover updates on a fresh reading, theme change, failure or switch to two windows", { timeout: 5000 }, async t => {
  let now = Date.UTC(2026, 8, 28, 12);
  t.mock.method(Date, "now", () => now);
  let payload = weekly(17, 0, 480000);
  const host = setupHost(t, { showAntigravity: false, showClaude: false }, () => {
    if (!payload) throw Error("offline");
    return { data: payload };
  });
  host.credential(".codex/auth.json", { access_token: "sample" });
  await host.start();
  const item = host.item("Codex");
  const initialWrites = item.writes;
  await host.refresh();
  assert.equal(item.writes, initialWrites, "identical readings keep an open native hover alive");
  assert.match(item.accessibilityInformation.label, /83% left.*%\/day/);
  assert.doesNotMatch(item.accessibilityInformation.label, /base64|\*\*/);

  payload = weekly(18, 0, 480000);
  await host.refresh();
  assert.match(item.text, /82%/);
  assert.match(item.tooltip.value, /82% left/);
  now += 3600000;
  payload = weekly(18, 0, 476400);
  await host.refresh();
  assert.match(item.tooltip.value, /14\.9%\/day/, "daily budget changes as refill approaches");
  const dark = item.tooltip.value;
  const requests = host.requests.length;
  now += 86400000;
  host.theme(4);
  assert.notEqual(item.tooltip.value, dark);
  const timelineText = hover => hover.replace(/data:image\/svg\+xml;base64,[^)]*/, "");
  assert.equal(timelineText(item.tooltip.value), timelineText(dark), "changing theme after midnight keeps the original observation");
  assert.equal(requests, host.requests.length, "repainting the chart uses the existing reading");

  payload = null;
  await host.refresh();
  assert.match(item.tooltip.value, /^Codex: offline/);
  assert.equal(item.accessibilityInformation.label, "Codex: offline");
  const errorWrites = item.writes;
  await host.refresh();
  assert.equal(item.writes, errorWrites);
  payload = { rate_limit: { primary_window: { used_percent: 85, reset_after_seconds: 2400 }, secondary_window: { used_percent: 10, reset_after_seconds: 500000 } } };
  await host.refresh();
  assert.match(item.tooltip.value, /5h: 15% left/);
  assert.match(item.text, /⏱ 15% \(40m\)/);
  assert.match(item.accessibilityInformation.label, /5h 15% left/);
  assert.doesNotMatch(item.accessibilityInformation.label, /command:/);
});

test("Claude refreshes expiring file credentials and keeps their shape and unrelated metadata", { timeout: 5000 }, async t => {
  const now = Date.UTC(2026, 10, 27, 12);
  t.mock.method(Date, "now", () => now);
  const headers = {
    "anthropic-ratelimit-unified-5h-utilization": "0.20",
    "anthropic-ratelimit-unified-5h-reset": String(now / 1000 + 3600),
    "anthropic-ratelimit-unified-7d-utilization": "10",
    "anthropic-ratelimit-unified-7d-reset": new Date(now + 500000000).toISOString(),
  };
  let rotate = true;
  const host = setupHost(t, { showAntigravity: false, showCodex: false }, req => req.path === "/v1/oauth/token"
    ? { data: { access_token: "fresh", ...(rotate ? { refresh_token: "rotated" } : {}), expires_in: 28800 } }
    : { headers });
  const oauth = { accessToken: "expired", refreshToken: "keep", expiresAt: now - 60000, scopes: ["user:inference"] };
  const file = host.credential(".claude/.credentials.json", { claudeAiOauth: oauth, extra: true });
  await host.start();
  const tokenRequest = host.requests.find(req => req.path === "/v1/oauth/token");
  assert.equal(tokenRequest.hostname, "platform.claude.com");
  assert.deepEqual(JSON.parse(tokenRequest.body), { grant_type: "refresh_token", refresh_token: "keep", client_id: "9d1c250a-e61b-44d9-88ed-5944d1962f5e" });
  const probe = host.requests.find(req => req.path === "/v1/messages");
  assert.equal(probe.headers.authorization, "Bearer fresh");
  const tooltip = host.item("Claude").tooltip.value;
  assert.match(tooltip, /80% left[\s\S]*90% left/);
  const clock = { hour: "numeric", minute: "2-digit" };
  assert.ok(tooltip.includes(new Date(now + 3600000).toLocaleTimeString(undefined, clock)), "epoch reset time");
  const weeklyReset = new Date(Date.UTC(2026, 11, 3, 6, 53));
  assert.ok(tooltip.includes(weeklyReset.toLocaleString(undefined, { weekday: "short", ...clock }).replace(",", "")), "RFC 3339 reset time");
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    claudeAiOauth: { ...oauth, accessToken: "fresh", refreshToken: "rotated", expiresAt: now + 28800000 },
    extra: true,
  });
  await host.refresh();
  assert.equal(host.requests.filter(req => req.path === "/v1/oauth/token").length, 1, "fresh credentials skip renewal");

  rotate = false;
  host.credential(".claude/.credentials.json", oauth);
  await host.refresh();
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { ...oauth, accessToken: "fresh", expiresAt: now + 28800000 });
});

test("switching Claude accounts during renewal keeps each token with its own account", { timeout: 5000 }, async t => {
  const entered = deferred(), release = deferred();
  const host = setupHost(t, { showAntigravity: false, showCodex: false }, async req => {
    if (req.path !== "/v1/oauth/token") return { headers: { "anthropic-ratelimit-unified-5h-utilization": "0.25" } };
    const { refresh_token } = JSON.parse(req.body);
    if (refresh_token === "refresh-A") {
      entered.resolve();
      await release.promise;
    }
    return { data: { access_token: "new-" + refresh_token } };
  });
  const credentials = (account, expired) => ({
    accessToken: account, refreshToken: "refresh-" + account, expiresAt: Date.now() + (expired ? -1 : 86400000),
  });
  const file = host.credential(".claude/.credentials.json", credentials("A", false));
  await host.start();
  host.credential(".claude/.credentials.json", credentials("A", true));
  const oldPoll = host.refresh();
  await entered.promise;
  host.credential(".claude/.credentials.json", credentials("B", true));
  try { await host.refresh(); } finally { release.resolve(); }
  await oldPoll;
  assert.equal(JSON.parse(fs.readFileSync(file)).accessToken, "new-refresh-B");
  const probes = host.requests.filter(req => req.path === "/v1/messages");
  assert.deepEqual(probes.map(req => req.headers.authorization).sort(), ["Bearer A", "Bearer new-refresh-A", "Bearer new-refresh-B"]);
});

test("a late poll cannot overwrite a newer reading, re-show a disabled provider, or update a disposed item", { timeout: 5000 }, async t => {
  let pending, entered;
  const host = setupHost(t, { showAntigravity: false, showClaude: false }, async () => {
    if (pending) {
      const response = pending;
      pending = null;
      entered.resolve();
      return response.promise;
    }
    return { data: weekly(70, 0) };
  });
  host.credential(".codex/auth.json", { access_token: "sample" });
  await host.start();
  const item = host.item("Codex");
  async function delayedRefresh() {
    const response = deferred();
    pending = response;
    entered = deferred();
    const finished = host.refresh();
    await entered.promise;
    return { finish: async () => { response.resolve({ data: weekly(99, 0) }); await finished; } };
  }

  const first = await delayedRefresh();
  await host.refresh();
  await first.finish();
  assert.match(item.text, /30%/);
  const second = await delayedRefresh();
  await host.configure({ showCodex: false });
  const hiddenWrites = item.writes;
  await second.finish();
  assert.equal(item.visible, false);
  assert.equal(item.writes, hiddenWrites);
  const before = host.requests.length;
  await host.refresh();
  assert.equal(host.requests.length, before, "disabled providers generate no traffic");
  await host.configure({ showCodex: true });
  await host.refresh();
  const third = await delayedRefresh();
  const lastWrites = item.writes;
  host.dispose();
  await third.finish();
  assert.equal(item.writes, lastWrites);
});

function agyReport(now, geminiFraction = 0.96, partnerFraction = 1) {
  return JSON.stringify({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", window: "weekly", remaining_fraction: geminiFraction, reset_time: new Date(now + 4 * 86400000).toISOString() },
              { id: "gemini-5h", window: "5h", remaining_fraction: 0.92, reset_time: new Date(now + 3 * 3600000).toISOString() },
            ],
          },
          {
            name: "Claude and GPT models",
            buckets: [
              { id: "3p-weekly", window: "weekly", remaining_fraction: partnerFraction },
              { id: "3p-5h", window: "5h", remaining_fraction: partnerFraction },
            ],
          },
        ],
      },
    },
  });
}

test("Antigravity polls agy CLI safely, coalesces overlapping polls, falls back to standard paths, and keeps hovers stable", { timeout: 5000 }, async t => {
  const now = new Date(2026, 11, 17, 23, 41, 0).getTime();
  t.mock.method(Date, "now", () => now);
  const entered = deferred(), release = deferred();
  let holdNext = false;
  let mode = "fallback";
  const host = setupHost(t, { showClaude: false, showCodex: false }, () => ({}), async call => {
    if (mode === "fallback" && call.program === "agy") {
      throw Object.assign(new Error("spawn agy ENOENT"), { code: "ENOENT" });
    }
    if (mode === "auth") {
      throw Object.assign(new Error("exit 1"), { code: 1, stderr: "Error: authentication required (https://secret.example/token)" });
    }
    if (mode === "old") {
      throw Object.assign(new Error("exit 1"), { code: 1, stderr: 'unknown command "usage" for "agy"' });
    }
    if (mode === "explicit-missing") {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }
    if (holdNext) {
      holdNext = false;
      entered.resolve();
      await release.promise;
    }
    return { stdout: agyReport(now) };
  });

  // Stage a fallback agy binary under ~/.gemini/bin so PATH ENOENT discovers and caches it.
  const fallbackName = process.platform === "win32" ? "agy.exe" : "agy";
  const fallbackBin = path.join(host.home, ".gemini", "bin", fallbackName);
  fs.mkdirSync(path.dirname(fallbackBin), { recursive: true });
  fs.writeFileSync(fallbackBin, "");

  await host.start();
  const item = host.item("Antigravity");
  assert.equal(item.command, undefined, "clicking the status bar item does not open a menu");
  assert.equal(item.text, "🟢 Antigravity  96% (4d) 🧊+39");
  assert.equal(item.tooltip.supportThemeIcons, true);
  assert.deepEqual(item.tooltip.isTrusted, {
    enabledCommands: ["usageQuotaBar.refresh", "usageQuotaBar.openSettings"],
  });
  assert.equal(host.execs.length, 2, "PATH ENOENT falls back to installed binary");
  assert.equal(host.execs[1].program, fallbackBin);
  assert.equal(host.execs[1].options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
  assert.equal(host.execs[1].options.env.BROWSER, "false");
  assert.equal(host.execs[1].options.windowsHide, true);

  // Subsequent identical polls reuse cached binary and skip tooltip reassignment.
  const writesBefore = item.writes;
  await host.refresh();
  assert.equal(host.execs.length, 3, "cached fallback binary avoids repeating PATH ENOENT");
  assert.equal(host.execs[2].program, fallbackBin);
  assert.equal(item.writes, writesBefore, "identical reading leaves open hover untouched");

  // Theme switch repaints SVG without spawning agy again.
  const darkHover = item.tooltip.value;
  host.theme(1);
  assert.notEqual(item.tooltip.value, darkHover);
  assert.equal(host.execs.length, 3);

  // Overlapping polls coalesce into one CLI execution.
  holdNext = true;
  const first = host.refresh();
  await entered.promise;
  const second = host.refresh();
  release.resolve();
  await Promise.all([first, second]);
  assert.equal(host.execs.length, 4);

  // Error classification hides raw stderr URLs and respects explicit agyPath without falling back.
  mode = "auth";
  await host.refresh();
  assert.match(item.tooltip.value, /not signed in — run agy login or open Antigravity/);
  assert.doesNotMatch(item.tooltip.value, /secret\.example/);

  mode = "old";
  await host.refresh();
  assert.match(item.tooltip.value, /update agy CLI to v1\.5\.22 or later/);

  mode = "explicit-missing";
  const beforeExplicit = host.execs.length;
  await host.configure({ agyPath: "~/missing/agy" });
  assert.equal(host.execs.length, beforeExplicit + 1, "explicit agyPath never falls through to another binary");
  assert.match(item.tooltip.value, /agy CLI not found at configured path/);
});

test("popover settings action opens extension settings", { timeout: 5000 }, async t => {
  const now = new Date(2026, 11, 17, 23, 41, 0).getTime();
  t.mock.method(Date, "now", () => now);
  const host = setupHost(
    t,
    { showAntigravity: true, showClaude: false, showCodex: false },
    () => ({}),
    () => ({ stdout: agyReport(now, 0.72, 1) }),
  );
  await host.start();
  const agItem = host.item("Antigravity");
  assert.match(agItem.tooltip.value, /\*\*Antigravity · 72% left\*\*/);

  await host.command("usageQuotaBar.openSettings");
  assert.deepEqual(host.executed.at(-1), {
    id: "workbench.action.openSettings",
    args: ["@ext:anthfgreco.usage-quota-bar"],
  });
});
