"use strict";
// Pure helpers (no vscode dependency) so they can be unit-tested with plain Node.

// 5h window reset: "1h23m" or "12m".
function fmtShort(seconds) {
  if (seconds == null || seconds < 0) return "?";
  const m = Math.floor(seconds / 60);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h >= 1) return mm > 0 ? `${h}h${mm}m` : `${h}h`;
  return `${mm}m`;
}

// 7d window reset: "5d" when >= 1 day, else hours & minutes.
function fmtLong(seconds) {
  if (seconds == null || seconds < 0) return "?";
  const days = Math.floor(seconds / 86400);
  if (days >= 1) return `${days}d`;
  return fmtShort(seconds);
}

// Precise time-left for tooltips: "6d 14h", "4h 19m", or "12m".
function fmtPrecise(seconds) {
  if (seconds == null || seconds < 0) return "?";
  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days >= 1) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours >= 1) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

// utilization header may be a 0..1 fraction or already a percentage -> percent USED
function parseUtil(v) {
  if (v == null) return null;
  const n = parseFloat(v);
  if (isNaN(n)) return null;
  return n <= 1 ? n * 100 : n;
}

// reset header is RFC3339 timestamp or epoch seconds -> seconds-from-now
function parseResetHeader(v, nowMs) {
  if (v == null) return null;
  const now = nowMs == null ? Date.now() : nowMs;
  if (/^\d+$/.test(String(v).trim())) {
    return Math.max(0, parseInt(v, 10) - Math.floor(now / 1000));
  }
  const t = Date.parse(v);
  if (isNaN(t)) return null;
  return Math.max(0, Math.floor((t - now) / 1000));
}

function accountFromJwt(idToken) {
  try {
    const payload = JSON.parse(
      Buffer.from(idToken.split(".")[1], "base64").toString("utf8")
    );
    const auth = payload["https://api.openai.com/auth"] || {};
    return auth.chatgpt_account_id || payload.account_id || null;
  } catch (_) {
    return null;
  }
}

// Emoji dot — renders in-color in ANY theme (incl. High Contrast, which suppresses
// custom status-bar text colors). remaining %: >30 green | <=30 amber | <=10 red.
function dotFor(rem) {
  if (rem == null) return "⚪";
  if (rem <= 10) return "🔴";
  if (rem <= 30) return "🟡";
  return "🟢";
}

// "on-pace" remaining % for a window that fully resets at its reset time:
// linear burn => remaining should track the fraction of the window still ahead.
function paceLine(timeLeftSec, windowSec) {
  if (!windowSec || windowSec <= 0 || timeLeftSec == null) return null;
  return Math.max(0, Math.min(100, (timeLeftSec / windowSec) * 100));
}

// 5h reveal (option 01): show when at/under the floor OR burning faster than pace.
// Markers intentionally omitted — the dot color + the appearance itself are the signal.
function reveal5h(rem, timeLeftSec, windowSec, opt) {
  if (rem == null) return true; // unknown -> show "—"
  if (rem <= opt.floor) return true;
  const line = paceLine(timeLeftSec, windowSec);
  if (line != null && rem < line - opt.fastMargin) return true; // too fast
  return false;
}

// 7d reveal (two-sided pace): too fast, OR surplus (lots left + reset soon), OR scarce.
function reveal7d(rem, timeLeftSec, windowSec, opt) {
  if (rem == null) return true;
  const line = paceLine(timeLeftSec, windowSec);
  if (line != null && rem < line - opt.fastMargin) return true; // too fast
  const frac = windowSec ? timeLeftSec / windowSec : 1;
  if (frac <= opt.soonFrac && rem >= opt.high) return true; // surplus -> use it
  if (rem <= opt.scarce) return true; // genuinely scarce
  return false;
}

// ---- tooltip (hover) ------------------------------------------------------
// VS Code kills an open status-bar hover whenever the tooltip STRING changes
// (vscode#128887: a mid-hover update dismisses the tooltip until you re-hover).
// So the tooltip must be a STABLE function of the quota state: absolute reset
// times rounded to the minute, and no live countdown ("in 1h23m") — countdowns
// churn every refresh and made the hover flash and vanish.

function resetClock(resetSec, nowMs) {
  if (resetSec == null) return null;
  const epoch = nowMs + resetSec * 1000;
  return new Date(Math.round(epoch / 60000) * 60000); // minute-rounded: absorbs API jitter
}

// 5h reset: "4:59 PM"
function clockShort(resetSec, nowMs) {
  if (resetSec != null && resetSec <= 0) return "soon"; // elapsed: constant, never now-anchored
  const d = resetClock(resetSec, nowMs);
  if (!d) return "unknown";
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

// 7d reset: "Thu 3:00 PM"
function clockLong(resetSec, nowMs) {
  if (resetSec != null && resetSec <= 0) return "soon"; // elapsed: constant, never now-anchored
  const d = resetClock(resetSec, nowMs);
  if (!d) return "unknown";
  return d
    .toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })
    .replace(",", "");
}

function tooltipFor(name, five, seven, nowMs) {
  return (
    `${name}\n` +
    `⏱ 5h: ${five.rem == null ? "—" : five.rem + "% left"} · resets ${clockShort(five.reset, nowMs)}\n` +
    `🗓 Weekly resets ${clockLong(seven.reset, nowMs)} (${seven.rem == null ? "—" : seven.rem + "% left"})`
  );
}

// Byte-stability above is necessary but not sufficient: VS Code (1.117.0
// statusbarItem.ts -> updatableHoverWidget.ts) DISPOSES an open hover whenever the
// tooltip string changes, and a provider under active use has genuine data churn
// (measured: Codex used_percent ticks ~1%/min), so even a jitter-proof tooltip is
// rewritten every refresh and the hover still dies mid-read. Gate rewrites on
// MATERIAL change only: reset clock rolled to a new window, error state flipped,
// or rem drifted >= driftPct from what the shown tooltip already says. Between
// commits the shown string is frozen (worst case ~driftPct-1 points stale), so an
// idle provider's hover lives forever and an active one survives ~5 min of ticks.

function remDelta(a, b) {
  if (a == null && b == null) return 0;
  if (a == null || b == null) return Infinity; // shape change ("—" <-> "N%") is material
  return Math.abs(a - b);
}

// Reset-time change detection uses minute-rounded EPOCHS, not rendered clock strings:
// when the true reset epoch sits within jitter range of an exact :30s-in-minute
// boundary, minute-rounding flips the rendered clock between adjacent minutes on
// every tick — a string compare would rewrite (and kill the hover) all window long.
// ±1 minute of movement is rounding wobble; >=2 is a real shift (rollovers jump hours).
function resetEpochMin(resetSec, nowMs) {
  if (resetSec == null) return "unknown";
  if (resetSec <= 0) return "soon"; // elapsed sentinel, matches clockShort/clockLong
  return Math.round((nowMs + resetSec * 1000) / 60000);
}

function resetMoved(a, b) {
  if (typeof a !== typeof b) return true; // epoch unit <-> "soon"/"unknown"
  if (typeof a === "string") return a !== b; // sentinel change
  return Math.abs(a - b) >= 2; // tolerate ±1 rounding wobble in the caller's unit
}

// prev: the snapshot committed with the currently-shown tooltip (null on first render).
// d: fetcher result — { error } or { five, seven }. Returns { tooltip, snap } to
// commit, or null to leave the shown string (and any open hover) untouched.
function nextTooltip(prev, name, d, nowMs, driftPct = 5) {
  const snap = d.error
    ? { error: String(d.error) }
    : {
        error: null,
        rem5: d.five.rem, rem7: d.seven.rem,
        m5: resetEpochMin(d.five.reset, nowMs), m7: resetEpochMin(d.seven.reset, nowMs),
      };
  let material;
  if (!prev) material = true;
  else if ((prev.error || null) !== (snap.error || null)) material = true;
  else if (snap.error) material = false; // same error string -> keep frozen
  else {
    material =
      resetMoved(prev.m5, snap.m5) || resetMoved(prev.m7, snap.m7) ||
      remDelta(prev.rem5, snap.rem5) >= driftPct ||
      remDelta(prev.rem7, snap.rem7) >= driftPct;
  }
  if (!material) return null;
  const tooltip = d.error ? `${name}: ${d.error}` : tooltipFor(name, d.five, d.seven, nowMs);
  return { tooltip, snap };
}

// ---- Codex weekly-only (v1.2) ---------------------------------------------
// July 2026: OpenAI removed Codex's 5h session window. The usage endpoint now
// returns the WEEKLY window in primary_window and secondary_window: null.
// Accounts not yet migrated still send the old two-window shape, so parsing is
// shape-detected: secondary present -> legacy {five, seven}; absent -> weekly.

const WEEK = 7 * 24 * 3600;

function parseCodexUsage(j, httpStatus, nowMs = Date.now()) {
  const rl = j.rate_limit || j;
  const p = rl.primary_window || rl.primaryWindow || j.primary_window || null;
  const s = rl.secondary_window || rl.secondaryWindow || j.secondary_window || null;
  const rem = (u) => (u == null ? null : Math.max(0, Math.round(100 - u)));
  if (s) { // legacy two-window shape
    if ((p ? p.used_percent : null) == null && s.used_percent == null)
      return { error: `no quota windows (HTTP ${httpStatus})` };
    return {
      five: { rem: rem(p ? p.used_percent : null), reset: p ? p.reset_after_seconds : null, win: (p && p.limit_window_seconds) || 5 * 3600 },
      seven: { rem: rem(s.used_percent), reset: s.reset_after_seconds, win: s.limit_window_seconds || WEEK },
    };
  }
  if (!p || p.used_percent == null) return { error: `no quota windows (HTTP ${httpStatus})` };
  const rc = j.rate_limit_reset_credits;
  const resetAt = Number.isFinite(p.reset_at) && p.reset_at > 0 ? p.reset_at * 1000 : null;
  const reset = resetAt == null ? p.reset_after_seconds : Math.max(0, (resetAt - nowMs) / 1000);
  return {
    weekly: { rem: rem(p.used_percent), reset, resetAt, win: p.limit_window_seconds || WEEK },
    resets: rc && typeof rc.available_count === "number" ? rc.available_count : null,
  };
}

// Undated credits contribute to the balance. Only dated, available credits have a marker.
function parseCreditsDetail(j) {
  const list = Array.isArray(j?.credits) ? j.credits : [];
  const available = list.filter(credit => credit?.status === "available");
  const count = typeof j?.available_count === "number" ? j.available_count : available.length;
  const byTime = new Map();
  for (const credit of available) {
    if (typeof credit.expires_at !== "string") continue;
    const at = Date.parse(credit.expires_at);
    if (Number.isFinite(at)) byTime.set(at, (byTime.get(at) || 0) + 1);
  }
  const expiries = Array.from(byTime, ([at, count]) => ({ at, count })).sort((a, b) => a.at - b.at);
  return { count, nearestExpiry: expiries[0]?.at ?? null, expiries };
}

// Whole days until expiry, ceiling. This churns at most once a day.
function daysUntil(epochMs, nowMs) {
  return Math.ceil((epochMs - nowMs) / 86400000);
}

// δ = remaining − on-pace remaining (7-day linear). Negative -> burning faster than even pace.
function paceDelta(rem, timeLeftSec, windowSec) {
  const line = paceLine(timeLeftSec, windowSec);
  if (rem == null || line == null) return null;
  return rem - line;
}

// Verdict with ±tol points of the weekly limit counted as on pace.
function paceState(rem, timeLeftSec, windowSec, tol) {
  const d = paceDelta(rem, timeLeftSec, windowSec);
  if (d == null) return null;
  if (d < -tol) return "hot";
  if (d > tol) return "cool";
  return "on";
}

function fmtSigned(d) {
  const r = Math.round(d);
  return r > 0 ? `+${r}` : r < 0 ? `−${Math.abs(r)}` : "±0"; // U+2212, house style
}

// Bar segment after "{dot} Codex ": no 🗓 (a single limit needs no icon anchor).
// Off-pace states include their delta directly (🔥−8 / 🧊+9). Reset credits stay
// separate as ↺N so the two numbers cannot be confused.
function codexSegment(rem, reset, win, tol, credits) {
  const base = `${rem == null ? "—" : rem + "%"} (${fmtLong(reset)})`;
  const st = paceState(rem, reset, win, tol);
  const delta = paceDelta(rem, reset, win);
  const glyph = st === "hot"
    ? `🔥${fmtSigned(delta)}`
    : st === "cool"
      ? `🧊${fmtSigned(delta)}`
      : "";
  const cr = credits != null && credits > 0 ? `↺${credits}` : "";
  return [base, glyph, cr].filter(Boolean).join(" ");
}

// Local calendar columns stay aligned across month and daylight-saving transitions.
function localDayNumber(at) {
  const d = new Date(at);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
}

function weekStrip(events, nowMs, light) {
  const colors = light
    ? { ink: "#30343a", dim: "#585d62", axis: "#a0a6ad", refill: "#24638f", credit: "#875817", surface: "#ffffff" }
    : { ink: "#e6e7e9", dim: "#bfbdc1", axis: "#71757b", refill: "#91c6ef", credit: "#f2bc73", surface: "#252526" };
  const x = day => 18 + day * 43.5;
  const line = (x1, y1, x2, y2, color, width = 1) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}"/>`;
  const label = (x, y, value, color, weight = 400, size = 12) =>
    `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-weight="${weight}">${value}</text>`;

  const refill = events.find(event => event.kind === "refill");
  const dailyCredits = Array(7).fill(0);
  for (const event of events) {
    if (event.kind === "credit" && event.day >= 0 && event.day < 7) dailyCredits[event.day] += event.count ?? 1;
  }
  const today = new Date(nowMs);
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const rail = 41;
  const art = [line(x(0), rail, x(6), rail, colors.axis)];
  if (refill) art.push(line(x(0), rail, x(Math.min(refill.day, 6)), rail, colors.refill, 2));
  for (let day = 0; day < 7; day++) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + day);
    const cx = x(day);
    art.push(label(cx, 12, day === 0 ? "Today" : weekday.format(date), day === 0 ? colors.ink : colors.dim, day === 0 ? 600 : 400));
    art.push(label(cx, 28, date.getDate(), colors.ink, 600));
    art.push(line(cx, rail - 3, cx, rail + 3, day === 0 ? colors.refill : colors.axis));
    const isRefill = day === refill?.day;
    if (isRefill) art.push(`<path fill="${colors.refill}" d="M ${cx} ${rail - 6} l 6 6 -6 6 -6 -6 z"/>`);
    const n = dailyCredits[day];
    if (!n) continue;
    const cy = isRefill ? rail + 16 : rail;
    if (isRefill) art.push(line(cx, rail + 5, cx, cy, colors.axis));
    const radius = n > 9 ? 9.5 : 6.7;
    art.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${colors.surface}" stroke="${colors.credit}" stroke-width="1.6"/>`);
    if (n > 1) art.push(label(cx, cy + 3.5, n > 99 ? "99+" : n, colors.ink, 600, 10.5));
  }
  const height = refill && dailyCredits[refill.day] ? 68 : 52;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="298" height="${height}" font-family="Segoe UI, sans-serif" text-anchor="middle">${art.join("")}</svg>`;
  return `![Seven days from today. Diamond for the weekly refill, circles for credit expiries.](data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")})`;
}

function creditLabel(count) {
  if (count == null) return "First credit expires";
  return count === 1 ? "1 credit expires" : `${count} credits expire`;
}

function tooltipForCodexWeekly(name, d, nowMs, tol = 5, light = false) {
  const w = d.weekly;
  const refillsIn = w.reset == null ? "refill time unknown" : w.reset <= 0 ? "refills soon" : `refills in **${fmtPrecise(w.reset)}**`;
  const header = `**${name} · ${w.rem == null ? "—" : w.rem + "%"} left** · ${refillsIn}`;
  const details = [];
  if (w.rem != null && w.reset > 0) details.push(`Budget **${(w.rem / (w.reset / 86400)).toFixed(1)}%/day**`);
  if (d.resets != null) details.push(`${d.resets} reset credit${d.resets === 1 ? "" : "s"}`);
  const sections = [[header, details.join(" · ")].filter(Boolean).join("  \n")];

  const today = localDayNumber(nowMs);
  const events = [];
  let refill;
  if (w.reset > 0) {
    const at = w.resetAt ?? nowMs + w.reset * 1000;
    refill = { kind: "refill", at, day: localDayNumber(at) - today };
    events.push(refill);
  }
  if (d.resets > 0) {
    // A nearest-only snapshot gives a deadline without saying how many expire then.
    const deadlines = d.creditExpiries ?? (d.resetsExpiry == null ? [] : [{ at: d.resetsExpiry }]);
    for (const { at, count } of deadlines) {
      if (at > nowMs) events.push({ kind: "credit", at, count, day: localDayNumber(at) - today });
    }
  }
  events.sort((a, b) => a.at - b.at);
  const first = events.find(event => event.kind === "credit");
  if (events.length) {
    let strip = weekStrip(events, nowMs, light);
    if (first && refill && (first.at < refill.at || first.day === refill.day)) {
      const seconds = Math.abs(refill.at - first.at) / 1000;
      const gap = seconds < 60 ? "less than 1m" : fmtPrecise(seconds);
      const relation = seconds === 0 ? "at" : `${gap} ${first.at < refill.at ? "before" : "after"}`;
      strip += `  \n${creditLabel(first.count)} **${relation}** the refill.`;
    }
    sections.push(strip);
    const date = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
    const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
    const rows = events.map(event => {
      const when = `${event.day >= 7 ? "Later · " : ""}${date.format(event.at)} · ${time.format(event.at)}`;
      if (event.kind === "refill") return `◆ **${when}** Weekly refill`;
      let text = `○ **${when}** ${creditLabel(event.count)}`;
      if (event === first) {
        const left = (event.at - nowMs) / 1000;
        text += left < 2 * 86400 ? ` (${fmtPrecise(left)} left)` : ` (within ${daysUntil(event.at, nowMs)}d)`;
      }
      return text;
    });
    sections.push(rows.join("  \n"));
  }
  const target = paceLine(w.reset, w.win);
  if (w.rem != null && target != null) {
    const delta = w.rem - target;
    const verdict = delta > tol ? "surplus" : delta < -tol ? "deficit" : "on pace";
    sections.push(`7-day target **${Math.round(target)}% left** · ${verdict} **${Math.round(delta) === 0 ? "0" : fmtSigned(delta)} pts**`);
  }
  return sections.join("\n\n");
}

// Keep weekly details in sync with the bar, including pace, budget and countdowns.
// Only skip identical content: a drift threshold leaves newly opened hovers stale.
function nextTooltipWeekly(prev, name, d, nowMs, tol, light) {
  const tooltip = d.error ? `${name}: ${d.error}` : tooltipForCodexWeekly(name, d, nowMs, tol, light);
  if (prev && prev.tooltip === tooltip) return null;
  return { tooltip, snap: { tooltip } };
}

module.exports = {
  fmtShort, fmtLong, fmtPrecise, parseUtil, parseResetHeader, accountFromJwt,
  dotFor, paceLine, reveal5h, reveal7d, tooltipFor, nextTooltip,
  parseCodexUsage, parseCreditsDetail, daysUntil,
  paceDelta, paceState, fmtSigned, codexSegment,
  tooltipForCodexWeekly, nextTooltipWeekly,
};
