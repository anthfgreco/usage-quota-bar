"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { statusView } = require("../lib");
const { parseAntigravityUsage, parseClaudeUsage, parseCodexUsage, parseCreditExpiries } = require("../quota");

const baseTime = new Date(2026, 10, 27, 14, 22, 30).getTime();
const options = { fiveFloor: 50, tol: 5 };

function legacy(five, fiveReset, seven, sevenReset) {
  return { observedAt: baseTime, five: { rem: five, reset: fiveReset, win: 18000 }, seven: { rem: seven, reset: sevenReset, win: 604800 } };
}

test("two-window status items reveal scarce, fast-burning, unknown and surplus windows", () => {
  const cases = [
    [legacy(82, 16200, 84, 584928), "🟢 Claude"],
    [legacy(82, 16200, 84, null), "🟢 Claude"],
    [legacy(50, 7200, 25, 86400), "🟡 Claude  ⏱ 50% (2h)  🗓 25% (1d)"],
    [legacy(60, 16200, 40, 432000), "🟢 Claude  ⏱ 60% (4h30m)  🗓 40% (5d)"],
    [legacy(75, 2700, 88, 72000), "🟢 Claude  🗓 88% (20h)"],
    [legacy(null, null, 10, 2700), "🔴 Claude  ⏱ — (?)  🗓 10% (45m)"],
  ];
  const colors = { "🟢": "charts.green", "🟡": "charts.yellow", "🔴": "charts.red" };
  for (const [data, expected] of cases) {
    const result = statusView("Claude", data, options);
    assert.equal(result.text, expected);
    assert.equal(result.color, colors[expected.split(" ")[0]]);
  }
  const custom = statusView("Claude", legacy(60, 4980, 90, 500000), { ...options, fiveFloor: 60 });
  assert.equal(custom.text, "🟢 Claude  ⏱ 60% (1h23m)");
});

test("legacy hovers tolerate polling jitter and small drift while reflecting real window changes", () => {
  const now = 1700000000000;
  const initial = legacy(12, 970, 86, 588550);
  const show = (data, offset, previous) => statusView("Codex", { ...data, observedAt: now + offset }, options, previous);
  const shown = show(initial, 0);
  assert.match(shown.tooltip, /5h: 12% left/);
  const jitter = show(legacy(8, 905, 82, 588485), 64800, shown.snapshot);
  assert.equal(jitter.tooltip, null, "subthreshold quota drift with reset clocks wobbling by a minute");
  assert.match(jitter.text, /8%/);
  const drift = show(legacy(7, 905, 86, 588485), 64800, jitter.snapshot);
  assert.match(drift.tooltip, /5h: 7% left/, "drift accumulates from the displayed reading");
  assert.match(show(legacy(12, 970, 81, 588550), 0, shown.snapshot).tooltip, /81% left/);
  assert.match(show(legacy(12, 1090, 86, 588550), 0, shown.snapshot).tooltip, /12% left/, "a two-minute reset shift is material");
  const missing = show(legacy(null, null, 86, 588550), 0, shown.snapshot);
  assert.match(missing.tooltip, /5h: — · resets unknown/);
  const elapsed = show(legacy(12, 0, 86, 588550), 0, shown.snapshot);
  assert.match(elapsed.tooltip, /resets soon/);
  assert.equal(show(legacy(12, -60, 86, 588490), 60000, elapsed.snapshot).tooltip, null);
});

function weekly(rem, reset, resets, extra = {}) {
  return { observedAt: baseTime, weekly: { rem, reset, win: 604800 }, resets, ...extra };
}
const view = data => statusView("Codex", data, options);
const plain = markdown => markdown.replace(/\*\*/g, "");

test("weekly balance, pace tolerance and usable daily budget agree with the status bar", () => {
  const data = weekly(79, 508032, 1);
  const onPace = view(data);
  assert.equal(onPace.text, "🟢 Codex  79% (5d) ↺1");
  assert.match(plain(onPace.tooltip), /84% left.*on pace −5 pts/);
  assert.match(statusView("Codex", data, { ...options, tol: 4 }).text, /🔥−5/);
  const exhausted = view(weekly(0, 302400, 0));
  assert.equal(exhausted.text, "🔴 Codex  0% (3d) 🔥−50");
  assert.match(plain(exhausted.tooltip), /Budget 0\.0%\/day/);
  assert.match(plain(exhausted.tooltip), /deficit −50 pts/);
  const soon = view(weekly(30, 0, null));
  assert.match(plain(soon.tooltip), /refills soon/);
  assert.doesNotMatch(soon.tooltip, /%\/day|data:image/);
  const unknown = view(weekly(30, null, null));
  assert.match(plain(unknown.tooltip), /refill time unknown/);
});

function strip(markdown) {
  const svg = Buffer.from(markdown.match(/data:image\/svg\+xml;base64,([^)]*)/)[1], "base64").toString();
  const attr = (tag, name) => Number(tag.match(new RegExp(name + '="([^"]+)"'))[1]);
  const labels = [...svg.matchAll(/<text\b([^>]*)>([^<]+)<\/text>/g)].map(([, tag, text]) => ({ x: attr(tag, "x"), text }));
  const rings = [...svg.matchAll(/<circle\b[^>]*>/g)].map(([tag]) => ({ x: attr(tag, "cx"), y: attr(tag, "cy") }));
  const path = svg.match(/<path\b[^>]*\bd="M\s*([\d.]+)[ ,]+([\d.]+)/i);
  const diamond = path && { x: Number(path[1]), top: Number(path[2]) };
  return { labels, rings, diamond };
}

test("Week strip groups credits by local day and lists their exact deadlines in time order", () => {
  const refill = new Date(2026, 10, 28, 17, 59);
  const early = new Date(2026, 10, 28, 16);
  const monday = new Date(2026, 10, 30, 18);
  const later = new Date(2026, 11, 7, 12);
  const data = parseCodexUsage({
    rate_limit: { primary_window: { used_percent: 73, reset_at: refill / 1000, reset_after_seconds: 1 } },
    rate_limit_reset_credits: { available_count: 4 },
  }, 200, baseTime);
  const available = at => ({ status: "available", expires_at: at });
  data.creditExpiries = parseCreditExpiries({ credits: [
    available(later.toISOString()), available(monday.toISOString()), available(early.toISOString()),
    available(monday.toISOString()), available(null), available("unknown"), available(new Date(baseTime).toISOString()),
    { status: "redeemed", expires_at: early.toISOString() },
  ] }, baseTime);
  const rendered = view(data);
  assert.equal(rendered.text, "🟡 Codex  27% (1d) 🧊+11 ↺4");
  const hover = plain(rendered.tooltip);
  assert.match(hover, /refills in 1d 3h[\s\S]+Budget 23\.5%\/day/);
  assert.match(hover, /7-day target 16% left.*surplus \+11 pts/);
  assert.match(hover, /1 credit expires 1h 59m before the refill/);
  const rows = hover.split("\n").filter(row => /^[○◆]/.test(row));
  assert.deepEqual(rows.map(row => row[0]), ["○", "◆", "○", "○"]);
  for (const [index, date] of [early, refill, monday, later].entries()) {
    assert.ok(rows[index].includes(date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })));
  }
  assert.match(rows[2], /2 credits expire/);
  assert.match(rows[3], /Later.*1 credit expires/);
  const { labels, rings, diamond } = strip(rendered.tooltip);
  const underDate = date => rings.find(ring => labels.some(label => label.text === date && label.x === ring.x));
  assert.equal(rings.length, 2, "only the two credit days within the strip get markers");
  const saturday = underDate("28"), mon = underDate("30");
  assert.equal(diamond.x, saturday.x, "the weekly refill aligns with its local date");
  assert.ok(saturday.y > mon.y && saturday.y > diamond.top, "a same-day credit stacks below the refill");
  assert.ok(labels.some(label => label.x === mon.x && label.text === "2"), "the ring displays the daily total");

  data.creditExpiries = [{ at: +early, count: 1 }, { at: +early + 60000, count: 1 }];
  const separate = view(data).tooltip;
  assert.equal((separate.match(/^○/gm) || []).length, 2, "different times on the same date stay separate");
  assert.equal(strip(separate).rings.length, 1);
  for (const [offset, expected] of [[0, /1 credit expires at the refill/], [90000, /1 credit expires 1m after the refill/]]) {
    data.creditExpiries = [{ at: +refill + offset, count: 1 }];
    assert.match(plain(view(data).tooltip), expected);
  }
});

test("Week strip uses calendar dates through a clock change and labels the next week as later", () => {
  const start = new Date(2026, 2, 7, 23, 45).getTime();
  const monday = new Date(2026, 2, 9, 0, 15).getTime();
  const followingSaturday = new Date(2026, 2, 14, 0, 1).getTime();
  const data = weekly(90, (followingSaturday - start) / 1000, 1, { observedAt: start, creditExpiries: [{ at: monday, count: 1 }] });
  const hover = statusView("Codex", data, options).tooltip;
  const { labels, rings } = strip(hover);
  assert.ok(labels.some(label => label.text === "9" && label.x === rings[0].x));
  assert.match(plain(hover), /◆\s+Later/);
});

test("provider errors distinguish unavailable quota from an expired Claude login", () => {
  const error = (name, reading) => statusView(name, reading, options);
  const codexErr = error("Codex", parseCodexUsage({}, 503, baseTime));
  assert.equal(codexErr.label, "Codex: no quota windows (HTTP 503)");
  assert.match(codexErr.tooltip, /Codex: no quota windows \(HTTP 503\)[\s\S]*command:usageQuotaBar\.openSettings/);
  const claudeErr = error("Claude", parseClaudeUsage({}, 500, false, baseTime));
  assert.equal(claudeErr.label, "Claude: no quota headers (HTTP 500)");
  for (const [status, refreshFailed] of [[401, false], [500, true]]) {
    assert.match(error("Claude", parseClaudeUsage({}, status, refreshFailed, baseTime)).tooltip, /open Claude Code to re-auth/);
  }
  const escaped = error("Antigravity", { error: "bad [link](https://example.com) *bold*\nsecond line" });
  assert.doesNotMatch(escaped.tooltip, /\[link\]\(https/);
  assert.match(escaped.tooltip, /\\\[link\\\]/);
  assert.equal(escaped.label, "Antigravity: bad [link](https://example.com) *bold* second line");
});

test("Antigravity parses agy usage JSON and renders Week strip cleanly without credit clutter", () => {
  const now = new Date(2026, 11, 17, 23, 41, 0).getTime();
  const weeklyReset = new Date(now + (6 * 86400 + 16 * 3600) * 1000);
  const fiveReset = new Date(now + (2 * 3600 + 55 * 60) * 1000);
  const payload = {
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Claude and GPT models",
            buckets: [
              { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1 },
              { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
            ],
          },
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.961644, reset_time: weeklyReset.toISOString() },
              { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.973603, reset_time: fiveReset.toISOString() },
              { id: "disabled-bucket", window: "weekly", remaining_fraction: 0.1, disabled: true },
            ],
          },
        ],
      },
    },
  };
  const reading = parseAntigravityUsage(payload, now);
  assert.equal(reading.weekly.rem, 96, "prefers shared Gemini pool");
  assert.equal(reading.five.rem, 97);
  assert.equal(reading.resets, null);

  const gemini = statusView("Antigravity", reading, options);
  assert.equal(gemini.text, "🟢 Antigravity  96% (6d)");
  const hover = plain(gemini.tooltip);
  assert.match(hover, /^Antigravity · 96% left\s+·\s+refills in 6d 16h/);
  assert.match(hover, /Budget 14\.4%\/day/);
  assert.doesNotMatch(hover, /reset credit|\(Gemini\)|Claude \/ GPT/i);
  assert.ok(hover.includes(fiveReset.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })));
  assert.match(gemini.tooltip, /command:usageQuotaBar\.refresh[\s\S]*command:usageQuotaBar\.openSettings/);
  assert.doesNotMatch(gemini.tooltip, /usageQuotaBar\.configure|circles for credit expiries/);
  assert.equal(strip(gemini.tooltip).rings.length, 0);
  assert.equal(strip(gemini.tooltip).diamond, null, "6d 16h from 11:41 PM lands on day 7 (Later)");
  assert.match(hover, /◆\s+Later/);
  assert.doesNotMatch(gemini.label, /command:|base64|\*\*|Claude \/ GPT/);

  // An in-week refill places the blue diamond inside the 7-day strip.
  const midWeek = { ...reading, weekly: { ...reading.weekly, reset: 4 * 86400 } };
  assert.ok(strip(statusView("Antigravity", midWeek, options).tooltip).diamond);

  // Untouched 100% bucket with missing or 1970 reset timestamp renders cleanly as full.
  const untouched = parseAntigravityUsage({
    groups: [{
      name: "Gemini Models",
      buckets: [
        { id: "gemini-weekly", window: "weekly", remaining_fraction: 1 },
        { id: "gemini-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
      ],
    }],
  }, now);
  assert.equal(untouched.weekly.reset, null);
  assert.equal(untouched.five.reset, null);
  const fullView = statusView("Antigravity", untouched, options);
  assert.equal(fullView.text, "🟢 Antigravity  100%");
  assert.match(plain(fullView.tooltip), /^Antigravity · 100% left\s+·\s+full/);
  assert.doesNotMatch(fullView.tooltip, /data:image|refill time unknown/);

  // Scarce 5h limit surfaces in the status bar and drives the dot color even with high weekly quota.
  const strained = { ...reading, five: { rem: 18, reset: 4800, win: 18000 } };
  const strainedView = statusView("Antigravity", strained, options);
  assert.equal(strainedView.text, "🟡 Antigravity  96% (6d) ⏱ 18% (1h20m)");
  assert.equal(strainedView.color, "charts.yellow");
});

test("Antigravity parser handles missing window fields, informational Workspace groups, and monthly windows", () => {
  const inferred = parseAntigravityUsage({
    groups: [
      {
        name: "Gemini 4 Argon",
        buckets: [
          { id: "argon-bucket", name: "Weekly Limit Remaining", remainingFraction: 0.5, resetTime: new Date(baseTime + 86400000).toISOString() },
          { id: "argon-short", name: "Five Hour Limit Remaining", remaining: { case: "remainingFraction", value: 0.75 } },
        ],
      },
    ],
  }, baseTime);
  assert.equal(inferred.weekly.rem, 50);
  assert.equal(inferred.five.rem, 75);

  const team = parseAntigravityUsage({
    status: "SUCCESS",
    command: { name: "usage", data: { groups: [{ name: "Gemini Teams Quota", buckets: [] }] } },
  }, baseTime);
  assert.equal(team.error, "Gemini Teams Quota (no percentage quota)");

  const monthly = statusView("Codex", {
    observedAt: baseTime,
    weekly: { rem: 66, reset: 29 * 86400 + 2 * 3600, win: 30 * 86400 },
    resets: 0,
  }, options);
  assert.match(plain(monthly.tooltip), /Monthly refill/);
  assert.match(plain(monthly.tooltip), /30-day target 97% left/);
});
