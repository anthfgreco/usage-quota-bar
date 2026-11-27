"use strict";
// Plain-Node unit tests for the pure logic in lib.js. Run: npm test  (or: node test/lib.test.js)
const L = require("../lib");
let pass = 0, fail = 0;
function eq(name, got, want) {
  if (got === want) pass++;
  else { fail++; console.log("FAIL", name, "got", JSON.stringify(got), "want", JSON.stringify(want)); }
}

// formatting
eq("fmtShort 1h23m", L.fmtShort(83 * 60), "1h23m");
eq("fmtShort 2h (no 0m)", L.fmtShort(2 * 3600), "2h");
eq("fmtShort 45m", L.fmtShort(45 * 60), "45m");
eq("fmtLong 6d", L.fmtLong(6.8 * 86400), "6d");
eq("fmtLong 20h (no 0m)", L.fmtLong(20 * 3600), "20h");

// dots
eq("dot green", L.dotFor(82), "🟢");
eq("dot amber", L.dotFor(30), "🟡");
eq("dot red", L.dotFor(8), "🔴");
eq("dot unknown", L.dotFor(null), "⚪");

// utilization / reset parsing
eq("util fraction -> pct", L.parseUtil("0.6"), 60);
eq("util already pct", L.parseUtil("83"), 83);
const now = 1700000000000;
eq("reset epoch +1h", L.parseResetHeader(String(1700000000 + 3600), now), 3600);
eq("reset rfc3339 +2h", L.parseResetHeader(new Date(now + 7200000).toISOString(), now), 7200);

// pace line
eq("pace 90", Math.round(L.paceLine(16200, 18000)), 90);
eq("pace null window", L.paceLine(100, 0), null);

// 5h reveal (floor 50, fast margin 12)
const o5 = { floor: 50, fastMargin: 12 };
eq("5h on-track hidden", L.reveal5h(82, 16200, 18000, o5), false);
eq("5h floor", L.reveal5h(45, 16200, 18000, o5), true);
eq("5h too-fast above floor", L.reveal5h(60, 16200, 18000, o5), true); // the key case
eq("5h unknown shows", L.reveal5h(null, 1, 1, o5), true);

// 7d reveal (fast margin 15, surplus, scarce 25)
const o7 = { fastMargin: 15, soonFrac: 2 / 7, high: 50, scarce: 25 };
eq("7d on-track hidden", L.reveal7d(84, 6.77 * 86400, 604800, o7), false); // loosened margin
eq("7d too-fast", L.reveal7d(40, 5 * 86400, 604800, o7), true);
eq("7d surplus", L.reveal7d(88, 1.5 * 86400, 604800, o7), true);
eq("7d scarce", L.reveal7d(20, 6 * 86400, 604800, o7), true);

// tooltip stability — VS Code kills an open status-bar hover whenever the tooltip
// STRING changes (vscode#128887), so the tooltip must be byte-identical across refresh
// ticks when the quota hasn't changed. Countdown text ("in 1h23m") and un-rounded
// clock times violate this: they churn every cycle and make the hover flash/vanish.
const T0 = 1700000000000;
const tipA = L.tooltipFor("Claude", { rem: 78, reset: 5000 }, { rem: 74, reset: 400000 }, T0);
// one refresh tick later: now +60s, resets ~60s lower with ±2-3s of API jitter
const tipB = L.tooltipFor("Claude", { rem: 78, reset: 5000 - 62 }, { rem: 74, reset: 400000 - 57 }, T0 + 60000);
eq("tooltip identical across tick (same quota)", tipA, tipB);
eq("tooltip has no countdown churn", tipA.includes("(in "), false);
eq("tooltip changes when quota changes",
  L.tooltipFor("Claude", { rem: 77, reset: 5000 }, { rem: 74, reset: 400000 }, T0) === tipA, false);
const tipNull = L.tooltipFor("Codex", { rem: null, reset: null }, { rem: null, reset: null }, T0);
eq("tooltip null rem shows dash", tipNull.includes("—"), true);
eq("tooltip null reset shows unknown", tipNull.includes("unknown"), true);

// elapsed resets (0, negative, or stale-past epochs clamped to 0) must render a
// CONSTANT string — anchoring them to "now" makes the tooltip advance one minute
// per refresh tick, re-triggering the flashing-hover bug while the API serves a
// stale window.
const el1 = L.tooltipFor("Claude", { rem: 78, reset: 0 }, { rem: 74, reset: 0 }, T0);
const el2 = L.tooltipFor("Claude", { rem: 78, reset: 0 }, { rem: 74, reset: 0 }, T0 + 60000);
eq("tooltip stable when reset elapsed (0)", el1, el2);
const ng1 = L.tooltipFor("Codex", { rem: 50, reset: -300 }, { rem: 60, reset: -300 }, T0);
const ng2 = L.tooltipFor("Codex", { rem: 50, reset: -300 }, { rem: 60, reset: -300 }, T0 + 60000);
eq("tooltip stable when reset elapsed (negative)", ng1, ng2);
eq("elapsed reset renders 'soon'", el1.includes("resets soon"), true);

// tooltip rewrite gating — byte-stability (above) is necessary but NOT sufficient:
// VS Code (verified in 1.117.0 statusbarItem.ts + updatableHoverWidget.ts) disposes an
// open hover whenever the tooltip STRING changes, and a provider under active use has
// GENUINE data churn (Codex used_percent ticks ~1%/min), so an always-fresh tooltip
// still kills the hover every refresh. Fix: commit a new tooltip string only on a
// MATERIAL change — reset clock rolled to a new window, error state flipped, or rem
// drifted >= driftPct from what the shown tooltip already says. nextTooltip(prev, name,
// d, nowMs) returns {tooltip, snap} to commit, or null to leave the shown string alone.
eq("nextTooltip exported", typeof L.nextTooltip, "function");
const D = (r5, s5, r7, s7) => ({ five: { rem: r5, reset: s5 }, seven: { rem: r7, reset: s7 } });

// first render always commits, with the same string tooltipFor builds
const g1 = L.nextTooltip(null, "Codex", D(12, 1778, 86, 588578), T0);
eq("first render commits", g1 !== null, true);
eq("first render tooltip matches tooltipFor", g1.tooltip,
  L.tooltipFor("Codex", { rem: 12, reset: 1778 }, { rem: 86, reset: 588578 }, T0));

// THE Codex bug: one tick later rem drifts 1% (12->11), resets ~60s lower -> no rewrite
eq("1% drift does not rewrite", L.nextTooltip(g1.snap, "Codex", D(11, 1712, 86, 588512), T0 + 65000), null);

// drift just under threshold (12 -> 8) -> still no rewrite
eq("4% drift does not rewrite", L.nextTooltip(g1.snap, "Codex", D(8, 1500, 86, 588300), T0 + 300000), null);

// drift at threshold (12 -> 7) -> rewrite, and the tooltip shows the fresh value
const g2 = L.nextTooltip(g1.snap, "Codex", D(7, 1400, 86, 588200), T0 + 360000);
eq("5% drift rewrites", g2 !== null, true);
eq("rewrite shows fresh rem", g2.tooltip.includes("7% left"), true);

// 7d drift gates independently
eq("7d 5% drift rewrites",
  L.nextTooltip(g1.snap, "Codex", D(12, 1700, 81, 588500), T0 + 65000) !== null, true);

// new 5h window: reset jumps forward -> clock changes -> rewrite even with rem stable
eq("new window rewrites",
  L.nextTooltip(g1.snap, "Codex", D(12, 1778 + 7200, 86, 588578), T0) !== null, true);

// null<->number rem shape change -> rewrite
eq("rem null->number rewrites",
  L.nextTooltip(g1.snap, "Codex", D(null, 1778, 86, 588578), T0) !== null, true);

// error transitions: appear -> rewrite (error text), persist -> frozen, clear -> rewrite
const gE = L.nextTooltip(g1.snap, "Codex", { error: "no quota headers (HTTP 500)" }, T0);
eq("error appearing rewrites", gE !== null, true);
eq("error tooltip text", gE.tooltip, "Codex: no quota headers (HTTP 500)");
eq("same error does not rewrite",
  L.nextTooltip(gE.snap, "Codex", { error: "no quota headers (HTTP 500)" }, T0 + 65000), null);
eq("error clearing rewrites",
  L.nextTooltip(gE.snap, "Codex", D(12, 1778, 86, 588578), T0 + 130000) !== null, true);

// rounding-boundary wobble — if a window's true reset epoch sits within jitter range
// of an exact :30s-in-minute boundary, minute-rounding flips the rendered clock
// between adjacent minutes on every tick. Comparing rendered clock strings therefore
// reintroduces per-tick rewrites (hover death) for that whole window. The gate must
// compare minute-rounded reset EPOCHS with ±1 min tolerance instead.
// T0 % 60000 == 20000, so reset=970s puts the reset epoch exactly at :30.000.
const gW = L.nextTooltip(null, "Codex", D(12, 970, 86, 588578), T0);
// next tick renders 200ms early: epoch reconstructs to :29.800 -> rounds to the LOWER
// minute. A string-comparing gate sees a "clock change" and rewrites; it must not.
eq("±1min rounding wobble does not rewrite (5h)",
  L.nextTooltip(gW.snap, "Codex", D(12, 905, 86, 588513), T0 + 64800), null);
// and the same wobble on the 7d window (reset epoch at :30.000 too: 588550s from T0)
const gW7 = L.nextTooltip(null, "Codex", D(12, 1778, 86, 588550), T0);
eq("±1min rounding wobble does not rewrite (7d)",
  L.nextTooltip(gW7.snap, "Codex", D(12, 1713, 86, 588485), T0 + 64800), null);
// genuine movement is still material: a 2-minute shift of the same window rewrites
eq("2min reset shift rewrites",
  L.nextTooltip(gW.snap, "Codex", D(12, 970 + 120, 86, 588578), T0) !== null, true);
// zero-crossing to elapsed ("soon") is material exactly once, then frozen
const gZ = L.nextTooltip(gW.snap, "Codex", D(12, 0, 86, 588578 - 970), T0 + 970000);
eq("reset elapsing rewrites once", gZ !== null, true);
eq("elapsed stays frozen",
  L.nextTooltip(gZ.snap, "Codex", D(12, -60, 86, 588578 - 1030), T0 + 1030000), null);

// ---- v1.2: Codex weekly-only (OpenAI removed the 5h window, July 2026) ----

// parseCodexUsage: new weekly-only shape (secondary_window null)
const WEEKLY_JSON = {
  rate_limit: {
    primary_window: { used_percent: 22, limit_window_seconds: 604800, reset_after_seconds: 508511 },
    secondary_window: null,
  },
  additional_rate_limits: [{
    limit_name: "GPT-5.3-Codex-Spark",
    rate_limit: { primary_window: { used_percent: 0, limit_window_seconds: 604800, reset_after_seconds: 604800 }, secondary_window: null },
  }],
  rate_limit_reset_credits: { available_count: 4 },
};
const pw = L.parseCodexUsage(WEEKLY_JSON, 200);
eq("parse weekly rem", pw.weekly.rem, 78);
eq("parse weekly reset", pw.weekly.reset, 508511);
eq("parse weekly win", pw.weekly.win, 604800);
eq("parse resets", pw.resets, 4);
eq("parse weekly has no five", pw.five === undefined, true);

// legacy two-window shape still parses (accounts not yet migrated)
const LEGACY_JSON = { rate_limit: {
  primary_window: { used_percent: 40, limit_window_seconds: 18000, reset_after_seconds: 9000 },
  secondary_window: { used_percent: 10, limit_window_seconds: 604800, reset_after_seconds: 500000 },
} };
const pl = L.parseCodexUsage(LEGACY_JSON, 200);
eq("legacy five rem", pl.five.rem, 60);
eq("legacy seven rem", pl.seven.rem, 90);
eq("legacy has no weekly", pl.weekly === undefined, true);

// degenerate shapes -> error
eq("no windows -> error", L.parseCodexUsage({}, 200).error, "no quota windows (HTTP 200)");
eq("weekly-only null used -> error",
  L.parseCodexUsage({ rate_limit: { primary_window: {}, secondary_window: null } }, 500).error,
  "no quota windows (HTTP 500)");

// pace verdicts (7-day linear) — tol 5; window 604800
eq("pace hot", L.paceState(78, 508511, 604800, 5), "hot");     // δ ≈ −6.08
eq("pace on (exactly -tol)", L.paceState(79, 508032, 604800, 5), "on"); // line 84, δ = −5 exactly
eq("pace cool", L.paceState(92, 129600, 604800, 5), "cool");   // line ≈ 21.4
eq("pace null rem", L.paceState(null, 1000, 604800, 5), null);
eq("pace null window", L.paceState(50, 1000, 0, 5), null);
eq("fmtSigned -6", L.fmtSigned(-6.08), "−6");
eq("fmtSigned +41", L.fmtSigned(40.6), "+41");
eq("fmtSigned zero", L.fmtSigned(0), "±0");

const MON_NOON = new Date(2026, 6, 13, 12).getTime();

// bar segment — 100% true 7-day math (no 🗓, credits after glyph, ↺ when on pace, hidden at 0)
eq("segment hot+credits", L.codexSegment(78, 508511, 604800, 5, 4), "78% (5d) 🔥−6 ↺4");
eq("segment hot no credits", L.codexSegment(78, 508511, 604800, 5, 0), "78% (5d) 🔥−6");
eq("segment on pace w/ credits", L.codexSegment(55, 336960, 604800, 5, 4), "55% (3d) ↺4");
eq("segment on pace bare", L.codexSegment(55, 336960, 604800, 5, null), "55% (3d)");
eq("segment cool", L.codexSegment(92, 129600, 604800, 5, 4), "92% (1d) 🧊+71 ↺4");
eq("segment unknown rem", L.codexSegment(null, null, 604800, 5, null), "— (?)");

// reset-credit details: nearest expiry among available credits only
const CREDIT_FIXTURE = {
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
const cd = L.parseCreditsDetail(CREDIT_FIXTURE);
eq("credits detail count", cd.count, 2);
eq("credits detail nearest", cd.nearestExpiry, Date.parse("2026-07-18T00:33:46.788614Z"));
eq("all null expiries have no nearest", L.parseCreditsDetail({
  credits: [
    { status: "available", expires_at: null },
    { status: "available", expires_at: null },
  ],
  available_count: 2,
}).nearestExpiry, null);
const red = L.parseCreditsDetail({
  credits: [
    { status: "redeemed", expires_at: "2026-07-15T00:00:00Z" },
    { status: "available", expires_at: "2026-07-20T00:00:00Z" },
  ],
});
eq("redeemed credits excluded", red.nearestExpiry, Date.parse("2026-07-20T00:00:00Z"));
eq("empty credits have no deadlines", L.parseCreditsDetail(null).expiries.length, 0);
const deadlines = L.parseCreditsDetail({ credits: [
  { status: "available", expires_at: "2026-12-07T17:00:00Z" },
  { status: "available", expires_at: "2026-11-30T18:00:00-05:00" },
  { status: "available", expires_at: "2026-11-30T23:00:00Z" },
  { status: "available", expires_at: null },
  { status: "available", expires_at: "invalid" },
  { status: "redeemed", expires_at: "2026-11-28T20:00:00Z" },
  null,
] });
eq("undated available credits count", deadlines.count, 5);
eq("identical instants grouped and sorted", JSON.stringify(deadlines.expiries), JSON.stringify([
  { at: Date.parse("2026-11-30T23:00:00Z"), count: 2 },
  { at: Date.parse("2026-12-07T17:00:00Z"), count: 1 },
]));

const WD = { weekly: { rem: 78, reset: 508511, win: 604800 }, resets: 4 };
const wt = L.tooltipForCodexWeekly("Codex", WD, MON_NOON, 5);
const sampleAt = new Date(2026, 10, 27, 14, 22, 30).getTime();
const refillAt = new Date(2026, 10, 28, 17, 59).getTime();
const early = new Date(2026, 10, 28, 16).getTime();
const monday = new Date(2026, 10, 30, 18).getTime();
const nextMonday = new Date(2026, 11, 7, 12).getTime();
const sample = {
  weekly: { rem: 27, reset: (refillAt - sampleAt) / 1000, resetAt: refillAt, win: 604800 },
  resets: 4,
  creditExpiries: [{ at: nextMonday, count: 1 }, { at: monday, count: 2 }, { at: early, count: 1 }],
};
const show = changes => L.tooltipForCodexWeekly("Codex", { ...sample, ...changes }, sampleAt);
const svgOf = tip => Buffer.from(tip.match(/base64,([A-Za-z0-9+/=]+)/)[1], "base64").toString();
const full = show({});
const svg = svgOf(full);
eq("daily budget and credit balance", full.includes("Budget **23.5%/day** · 4 reset credits"), true);
eq("refill countdown", full.includes("**Codex · 27% left** · refills in **1d 3h**"), true);
eq("weekly pace and signed point delta", full.includes("7-day target **16% left** · surplus **+11 pts**"), true);
eq("refill-day gap", full.includes("1 credit expires **1h 59m before** the refill."), true);
eq("two in-range credit days", (svg.match(/<circle /g) || []).length, 2);
eq("credit on refill day stacks under diamond", svg.includes('cx="61.5" cy="57"'), true);
eq("last day in strip crosses month", svg.includes('>3</text>'), true);
eq("numbered group in strip", svg.includes('font-size="10.5" font-weight="600">2</text>'), true);
const rows = full.split("\n").filter(row => /^[○◆]/.test(row));
eq("ledger order includes all dates", rows.map(row => row[0]).join(""), "○◆○○");
eq("later deadline beyond strip", rows[3].startsWith("○ **Later · "), true);
eq("grouped deadline shown in ledger", rows[2].endsWith("2 credits expire  "), true);
const sameDay = show({ creditExpiries: [{ at: early, count: 1 }, { at: early + 60000, count: 1 }] });
eq("different times on same date get two ledger rows", (sameDay.match(/^○/gm) || []).length, 2);
eq("different times on same date share one ring", (svgOf(sameDay).match(/<circle /g) || []).length, 1);
eq("credit immediately after refill", show({ creditExpiries: [{ at: refillAt + 90000, count: 1 }] }).includes("**1m after**"), true);
eq("simultaneous credit and refill", show({ creditExpiries: [{ at: refillAt, count: 2 }] }).includes("2 credits expire **at** the refill."), true);
const nearestOnly = show({ creditExpiries: undefined, resetsExpiry: monday });
eq("nearest-only snapshot keeps its uncertainty", nearestOnly.includes("First credit expires (within 4d)"), true);
eq("undated credits still appear in balance", show({ creditExpiries: [] }).includes("4 reset credits"), true);
eq("no invented dates with no detail", /^○/m.test(show({ creditExpiries: [] })), false);
eq("expired credits hidden", /^○/m.test(show({ creditExpiries: [{ at: sampleAt, count: 1 }] })), false);
eq("zero balance ignores stale deadlines", /^○/m.test(show({ resets: 0 })), false);
const atZero = show({ weekly: { rem: 0, reset: 302400, win: 604800 } });
eq("exhausted quota keeps zero daily budget", atZero.includes("Budget **0.0%/day**"), true);
eq("deficit sign", atZero.includes("deficit **−50 pts**"), true);
eq("exact target", show({ weekly: { rem: 50, reset: 302400, win: 604800 } }).includes("on pace **0 pts**"), true);
const elapsed = show({ weekly: { rem: 27, reset: 0, win: 604800 }, resets: null });
eq("elapsed refill stays constant", elapsed.includes("refills soon"), true);
eq("elapsed window has no fabricated strip or budget", /base64|%\/day/.test(elapsed), false);
const missing = show({ weekly: { rem: 50, reset: null, win: 604800 }, resets: null });
eq("unknown refill is explicit", missing.includes("refill time unknown"), true);
const absolute = L.parseCodexUsage({
  rate_limit: { primary_window: { used_percent: 73, reset_at: refillAt / 1000, reset_after_seconds: 1 } },
}, 200, sampleAt).weekly;
eq("absolute refill time takes priority", absolute.reset, (refillAt - sampleAt) / 1000);
eq("absolute refill timestamp retained", absolute.resetAt, refillAt);

// Day columns use local dates even when a daylight-saving change shortens the week.
const beforeDst = new Date(2026, 2, 7, 23, 45).getTime();
const afterDst = new Date(2026, 2, 9, 0, 15).getTime();
const outsideStrip = new Date(2026, 2, 14, 0, 1).getTime();
const acrossDst = L.tooltipForCodexWeekly("Codex", {
  weekly: { rem: 90, reset: (outsideStrip - beforeDst) / 1000, win: 604800 },
  resets: 1, creditExpiries: [{ at: afterDst, count: 1 }],
}, beforeDst);
eq("deadline two calendar dates ahead is in the third column", svgOf(acrossDst).includes('cx="105"'), true);
eq("refill seven calendar dates ahead is listed as later", acrossDst.includes("◆ **Later · "), true);

// weekly rewrite gate
const gw1 = L.nextTooltipWeekly(null, "Codex", WD, MON_NOON, 5);
eq("weekly gate first render commits", gw1 !== null, true);
eq("weekly gate tooltip matches builder", gw1.tooltip, wt);
eq("identical weekly data does not rewrite", L.nextTooltipWeekly(gw1.snap, "Codex", WD, MON_NOON, 5), null);
eq("weekly rem change rewrites", L.nextTooltipWeekly(gw1.snap, "Codex",
  { ...WD, weekly: { rem: 77, reset: 508511, win: 604800 } }, MON_NOON, 5) !== null, true);
eq("credits change rewrites", L.nextTooltipWeekly(gw1.snap, "Codex",
  { ...WD, resets: 3 }, MON_NOON, 5) !== null, true);
// error flip both ways, frozen while persisting
const gwE = L.nextTooltipWeekly(gw1.snap, "Codex", { error: "no Codex credentials found" }, MON_NOON, 5);
eq("weekly error rewrites", gwE !== null, true);
eq("weekly error text", gwE.tooltip, "Codex: no Codex credentials found");
eq("weekly same error frozen", L.nextTooltipWeekly(gwE.snap, "Codex",
  { error: "no Codex credentials found" }, MON_NOON + 62000, 5), null);
eq("weekly error clear rewrites", L.nextTooltipWeekly(gwE.snap, "Codex", WD, MON_NOON, 5) !== null, true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
