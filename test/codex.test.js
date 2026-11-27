// Codex weekly-only end-to-end: mocked https serves the sanitized 2026-07-14
// payload; fetchCodex must parse the new shape and renderCodex must produce the
// always-on segment. Also guards the legacy two-window fallback.
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const fixtureHome = fs.mkdtempSync(path.join(os.tmpdir(), "uqb-codex-"));
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;
fs.mkdirSync(path.join(fixtureHome, ".codex"));
function useAccount(account) {
  fs.writeFileSync(path.join(fixtureHome, ".codex", "auth.json"),
    JSON.stringify({ tokens: { access_token: "CODEX_TOKEN", account_id: account } }));
}
useAccount("acct_test");

const usage = {
  plan_type: "pro",
  rate_limit: {
    allowed: true, limit_reached: false,
    primary_window: { used_percent: 22, limit_window_seconds: 604800, reset_after_seconds: 508511 },
    secondary_window: null,
  },
  additional_rate_limits: [{
    limit_name: "GPT-5.3-Codex-Spark",
    rate_limit: { primary_window: { used_percent: 0, limit_window_seconds: 604800, reset_after_seconds: 604800 }, secondary_window: null },
  }],
  rate_limit_reset_credits: { available_count: 4 },
};
const credits = {
  credits: [
    { id: "RateLimitResetCredit_aaa", reset_type: "codex_rate_limits",
      status: "available", granted_at: "2026-06-18T00:33:46.788614Z",
      expires_at: "2026-07-18T00:33:46.788614Z",
      redeem_started_at: null, redeemed_at: null, title: "Full reset", description: "..." },
    { id: "RateLimitResetCredit_bbb", reset_type: "codex_rate_limits",
      status: "available", granted_at: "2026-06-27T00:03:01.980864Z",
      expires_at: "2026-07-27T00:03:01.980864Z",
      redeem_started_at: null, redeemed_at: null, title: "Full reset", description: "..." },
  ],
  available_count: 2,
  total_earned_count: 0,
};

const Module = require("module");
const vscodeStub = {
  workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
  window: { activeColorTheme: { kind: 2 } },
  ColorThemeKind: { Light: 1, HighContrastLight: 4 },
  MarkdownString: class { constructor(value) { this.value = value; } },
  StatusBarAlignment: { Right: 2 },
  ThemeColor: class { constructor(id) { this.id = id; } },
  commands: { registerCommand: () => ({}) },
};
const seen = { auth: null, account: null, usageRequests: 0, creditsRequests: 0 };
let detailStatus = 200;
const httpsStub = {
  request(opts, cb) {
    seen.auth = opts.headers.authorization;
    seen.account = opts.headers["chatgpt-account-id"];
    let body = JSON.stringify(usage);
    let status = 200;
    if (opts.path === "/backend-api/wham/usage") seen.usageRequests++;
    else if (opts.path === "/backend-api/wham/rate-limit-reset-credits") {
      seen.creditsRequests++;
      body = JSON.stringify(credits);
      status = detailStatus;
    } else body = JSON.stringify({ error: "unexpected path" });
    const res = { statusCode: status, headers: {},
      on(ev, fn) { if (ev === "data") fn(body); if (ev === "end") fn(); return this; } };
    return { on() { return this; }, setTimeout() { return this; }, write() {}, end() { cb(res); } };
  },
};
const origLoad = Module._load;
Module._load = function (req, ...a) {
  if (req === "vscode") return vscodeStub;
  if (req === "https") return httpsStub;
  return origLoad.call(this, req, ...a);
};

const ext = require(path.join(__dirname, "..", "extension.js"));
const I = ext._internal;

Module._load = origLoad;

(async () => {
  let now = new Date(2026, 6, 13, 12).getTime();
  Date.now = () => now;
  const [d, again] = await Promise.all([I.fetchCodex(), I.fetchCodex()]);
  const opt = { tol: 5, fiveFloor: 50 };
  const item = {};
  I.renderCodex(item, "Codex", d, opt);
  assert.equal(seen.auth, "Bearer CODEX_TOKEN");
  assert.equal(seen.account, "acct_test");
  assert.equal(seen.usageRequests, 2);
  assert.equal(seen.creditsRequests, 1, "overlapping requests share credit details");
  assert.equal(d.creditExpiries, again.creditExpiries);
  assert.equal(d.creditExpiries.length, 2, "show only reported deadlines with a partial schedule");
  assert.equal(d.creditExpiries[0].at, Date.parse(credits.credits[0].expires_at));
  assert.equal(item.text, "🟢 Codex  78% (5d) 🔥−6 ↺4");
  assert.equal(item.color.id, "charts.green");
  assert.ok(item.tooltip.value.includes("4 reset credits"));
  assert.ok(item.tooltip.value.includes("13.3%/day"));
  assert.ok(item.tooltip.value.includes("deficit **−6 pts**"));

  useAccount("acct_other");
  detailStatus = 503;
  assert.deepEqual((await I.fetchCodex()).creditExpiries, [], "account switch cannot reuse deadlines");
  assert.equal(seen.creditsRequests, 2);
  usage.rate_limit_reset_credits.available_count = 3;
  detailStatus = 200;
  credits.credits[0].expires_at = new Date(now + 45000).toISOString();
  assert.equal((await I.fetchCodex()).creditExpiries.length, 2, "changed balance refreshes detail");
  now += 45001;
  assert.equal((await I.fetchCodex()).creditExpiries.length, 1, "deadline invalidates the hourly cache");
  assert.equal(seen.creditsRequests, 4);
  usage.rate_limit_reset_credits.available_count = 0;
  assert.equal((await I.fetchCodex()).resets, 0);
  assert.equal(seen.creditsRequests, 4, "empty balance skips detail lookup");
  usage.rate_limit_reset_credits.available_count = 3;
  await I.fetchCodex();
  assert.equal(seen.creditsRequests, 5, "reacquired credits fetch a new schedule");

  const legacy = {
    five: { rem: 60, reset: 9000, win: 18000 },
    seven: { rem: 90, reset: 500000, win: 604800 },
  };
  I.renderCodex(item, "Codex", legacy, opt, now);
  assert.equal(typeof item.tooltip, "string", "legacy accounts keep the two-window hover");
  assert.ok(item.text.includes("Codex"));
  I.renderCodex(item, "Codex", { error: "no Codex credentials found" }, opt, now);
  assert.equal(item.text, "⚪ Codex —");
  assert.equal(item.tooltip, "Codex: no Codex credentials found");
  console.log("Codex fetch, credit schedule and native tooltip checks passed");
})().catch(e => { console.error(e); process.exitCode = 1; })
  .finally(() => fs.rmSync(fixtureHome, { recursive: true, force: true }));
