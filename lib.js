"use strict";

const { formatDuration, weeklySchedule } = require("./weekly");

const SECONDS_PER_DAY = 86400;
const MS_PER_MINUTE = 60000;
const EN_SPACE = "\u2002";
const WIDE_SEP = `${EN_SPACE}·${EN_SPACE}`;

const TWO_WINDOW_DRIFT_PCT = 5;
const TWO_WINDOW_CLOCK_JITTER_MIN = 2;
const FIVE_HOUR_PACE_MARGIN = 12;
const WEEKLY_SCARCE_FLOOR = 25;
const WEEKLY_PACE_MARGIN = 15;
const SURPLUS_REVEAL_DAYS = 2;
const SURPLUS_REVEAL_MIN_REM = 50;

const TRUSTED_COMMANDS = ["usageQuotaBar.refresh", "usageQuotaBar.openSettings"];

const ACTION_BAR = [
  "[$(refresh) Refresh](command:usageQuotaBar.refresh)",
  "[$(gear) Settings](command:usageQuotaBar.openSettings)",
].join(WIDE_SEP);

function collapseWhitespace(text) {
  return String(text).replace(/\s+/g, " ").trim();
}

function escapeMarkdown(text) {
  return collapseWhitespace(text).replace(/[\\`*_[\]<>]/g, "\\$&");
}

function windowDays(win) {
  return win > 0 ? Math.round(win / SECONDS_PER_DAY) : 7;
}

// High-contrast themes can suppress status bar colors. The dot also carries the quota level.
function indicator(rem) {
  if (rem == null) return { dot: "⚪", color: "charts.yellow" };
  if (rem <= 10) return { dot: "🔴", color: "charts.red" };
  if (rem <= 30) return { dot: "🟡", color: "charts.yellow" };
  return { dot: "🟢", color: "charts.green" };
}

function worstIndicator(values) {
  const known = values.filter((value) => value != null);
  return indicator(known.length ? Math.min(...known) : null);
}

function percent(rem) {
  return rem == null ? "—" : `${rem}%`;
}

function balanceText(rem) {
  return rem == null ? "—" : `${rem}% left`;
}

function compactDuration(seconds, includeDays = true) {
  if (seconds == null || seconds < 0) return "?";
  const days = Math.floor(seconds / SECONDS_PER_DAY);
  if (includeDays && days > 0) return `${days}d`;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours === 0) return `${remainder}m`;
  return remainder > 0 ? `${hours}h${remainder}m` : `${hours}h`;
}

function paceTarget({ reset, win }) {
  if (win <= 0 || reset == null) return null;
  return Math.max(0, Math.min(100, (reset / win) * 100));
}

function shouldShowFiveHour(five, fiveFloor) {
  if (five.rem == null || five.rem <= fiveFloor) return true;
  const target = paceTarget(five);
  return target != null && five.rem < target - FIVE_HOUR_PACE_MARGIN;
}

function classifyReset(seconds, nowMs) {
  if (seconds == null) return { kind: "unknown" };
  if (seconds <= 0) return { kind: "soon" };
  return { kind: "at", minute: Math.round((nowMs + seconds * 1000) / MS_PER_MINUTE) };
}

function formatLocalReset(reset, showWeekday = false) {
  if (reset.kind !== "at") return reset.kind;
  const date = new Date(reset.minute * MS_PER_MINUTE);
  const time = { hour: "numeric", minute: "2-digit" };
  if (showWeekday) {
    return date.toLocaleString(undefined, { weekday: "short", ...time }).replace(",", "");
  }
  return date.toLocaleTimeString(undefined, time);
}

function windowChanged(before, after) {
  if (!before && !after) return false;
  if (!before || !after) return true;

  if (before.rem == null || after.rem == null) {
    if (before.rem !== after.rem) return true;
  } else if (Math.abs(before.rem - after.rem) >= TWO_WINDOW_DRIFT_PCT) {
    return true;
  }

  if (before.reset.kind !== after.reset.kind) return true;
  if (before.reset.kind === "at") {
    return Math.abs(before.reset.minute - after.reset.minute) >= TWO_WINDOW_CLOCK_JITTER_MIN;
  }
  return false;
}

function twoWindowStatus(name, reading, fiveFloor, previous) {
  const { five, seven, observedAt: nowMs } = reading;
  const { dot, color } = worstIndicator([five?.rem, seven?.rem]);
  const parts = [`${dot} ${name}`];

  if (five && shouldShowFiveHour(five, fiveFloor)) {
    parts.push(`⏱ ${percent(five.rem)} (${compactDuration(five.reset, false)})`);
  }

  if (seven) {
    const weeklyTarget = paceTarget(seven);
    const surplusTargetCutoff = 100 * (SURPLUS_REVEAL_DAYS / 7);
    // A 15-point margin absorbs normal early-week usage when the linear target is close to 100%.
    const showSeven =
      seven.rem == null ||
      seven.rem <= WEEKLY_SCARCE_FLOOR ||
      (weeklyTarget != null && seven.rem < weeklyTarget - WEEKLY_PACE_MARGIN) ||
      (weeklyTarget != null &&
        weeklyTarget <= surplusTargetCutoff &&
        seven.rem >= SURPLUS_REVEAL_MIN_REM);
    if (showSeven) {
      parts.push(`🗓 ${percent(seven.rem)} (${compactDuration(seven.reset)})`);
    }
  }

  const text = parts.join("  ");
  const snapshot = {
    kind: "twoWindow",
    five: five ? { rem: five.rem, reset: classifyReset(five.reset, nowMs) } : null,
    seven: seven ? { rem: seven.rem, reset: classifyReset(seven.reset, nowMs) } : null,
  };

  // VS Code dismisses a hover on assignment (vscode#128887). A one-minute wobble in
  // the rounded API clock and small balance drift should leave a two-window hover open.
  if (
    previous?.kind === "twoWindow" &&
    !windowChanged(previous.five, snapshot.five) &&
    !windowChanged(previous.seven, snapshot.seven)
  ) {
    return { text, color, tooltip: null, snapshot: previous };
  }

  const hoverLines = [`**${escapeMarkdown(name)}**`];
  const labelParts = [name];
  if (five) {
    const fiveBalance = balanceText(five.rem);
    const fiveReset = formatLocalReset(snapshot.five.reset);
    hoverLines.push(`⏱ 5h: ${fiveBalance} · resets ${fiveReset}`);
    labelParts.push(`5h ${fiveBalance}`, `resets ${fiveReset}`);
  }
  if (seven) {
    const sevenBalance = balanceText(seven.rem);
    const sevenReset = formatLocalReset(snapshot.seven.reset, true);
    hoverLines.push(`🗓 Weekly resets ${sevenReset} (${sevenBalance})`);
    labelParts.push(`Weekly resets ${sevenReset}`, sevenBalance);
  }

  const tooltip = [hoverLines.join("  \n"), "---", ACTION_BAR].join("\n\n");
  return { text, color, tooltip, label: labelParts.join(", "), snapshot };
}

function formatFiveDetail(five, nowMs) {
  if (!five) return null;
  const pct = percent(five.rem);
  const reset = classifyReset(five.reset, nowMs);
  if (reset.kind === "unknown") {
    return { md: `5h **${pct} left**`, plain: `5h ${pct} left` };
  }
  const when = formatLocalReset(reset);
  return { md: `5h **${pct} left** (resets ${when})`, plain: `5h ${pct} left, resets ${when}` };
}

function describeWeeklyRefill(rem, reset) {
  if (reset == null) {
    if (rem === 100) {
      return { statusSuffix: "", md: "full", plain: "full" };
    }
    return { statusSuffix: " (?)", md: "refill time unknown", plain: "refill time unknown" };
  }
  const statusSuffix = ` (${compactDuration(reset)})`;
  if (reset <= 0) {
    return { statusSuffix, md: "refills soon", plain: "refills soon" };
  }
  const duration = formatDuration(reset);
  return { statusSuffix, md: `refills in **${duration}**`, plain: `refills in ${duration}` };
}

function formatWeeklyPace(rem, target, days, paceTolerance) {
  const delta = rem - target;
  const rounded = Math.round(delta);
  let signed = "0";
  if (rounded > 0) signed = `+${rounded}`;
  else if (rounded < 0) signed = `−${Math.abs(rounded)}`;

  let verdict = "on pace";
  let badge = null;
  if (delta > paceTolerance) {
    verdict = "surplus";
    badge = `🧊${signed}`;
  } else if (delta < -paceTolerance) {
    verdict = "deficit";
    badge = `🔥${signed}`;
  }

  const line = `${days}-day target **${Math.round(target)}% left**${WIDE_SEP}${verdict} **${signed} pts**`;
  return { badge, line };
}

function creditBalanceText(available) {
  return available === 1 ? "1 reset credit" : `${available} reset credits`;
}

function weeklyStatus(name, reading, { fiveFloor, paceTolerance, light }) {
  const { weekly, five, credits, observedAt: nowMs } = reading;
  const { rem, reset } = weekly;
  const { dot, color } = worstIndicator([rem, five?.rem]);
  const pct = percent(rem);
  const days = windowDays(weekly.win);
  const refill = describeWeeklyRefill(rem, reset);

  const parts = [`${dot} ${name}  ${pct}${refill.statusSuffix}`];
  const target = paceTarget(weekly);
  let paceLine = null;
  if (target != null && rem != null) {
    const pace = formatWeeklyPace(rem, target, days, paceTolerance);
    if (pace.badge) parts.push(pace.badge);
    paceLine = pace.line;
  }

  if (five && shouldShowFiveHour(five, fiveFloor)) {
    const fiveWhen = five.reset != null ? ` (${compactDuration(five.reset, false)})` : "";
    parts.push(`⏱ ${percent(five.rem)}${fiveWhen}`);
  }
  if (credits != null && credits.available > 0) {
    parts.push(`↺${credits.available}`);
  }

  const title = `${name} · ${pct} left`;
  const heading = `**${escapeMarkdown(title)}**${WIDE_SEP}${refill.md}`;
  const budget =
    rem != null && reset != null && reset > 0
      ? `${(rem / (reset / SECONDS_PER_DAY)).toFixed(1)}%/day`
      : null;
  const fiveDetail = formatFiveDetail(five, nowMs);
  const creditsSummary = credits == null ? null : creditBalanceText(credits.available);

  const detailParts = [];
  if (budget) detailParts.push(`Budget **${budget}**`);
  if (fiveDetail) detailParts.push(fiveDetail.md);
  if (creditsSummary) detailParts.push(creditsSummary);

  const header = detailParts.length > 0 ? `${heading}  \n${detailParts.join(WIDE_SEP)}` : heading;

  const schedule = weeklySchedule({
    refillSeconds: reset,
    windowDays: days,
    creditExpiries: credits && credits.available > 0 ? credits.expiries : [],
    nowMs,
    light,
  });

  const sections = [header];
  if (schedule) {
    sections.push(schedule.stripBlock, schedule.deadlines);
  }
  if (paceLine) sections.push(paceLine);
  sections.push("---", ACTION_BAR);

  // A native Markdown tooltip with an embedded image needs a separate spoken label.
  const labelParts = [title, refill.plain];
  if (budget) labelParts.push(`Budget ${budget}`);
  if (fiveDetail) labelParts.push(fiveDetail.plain);
  if (creditsSummary) labelParts.push(creditsSummary);

  return {
    text: parts.join(" "),
    color,
    tooltip: sections.join("\n\n"),
    label: labelParts.join(", "),
  };
}

function statusView(name, reading, options, previous) {
  if (reading.kind === "twoWindow") {
    return twoWindowStatus(name, reading, options.fiveFloor, previous);
  }

  let view;
  if (reading.kind === "error") {
    const { dot, color } = indicator(null);
    const plainError = `${name}: ${collapseWhitespace(reading.error)}`;
    view = {
      text: `${dot} ${name} —`,
      color,
      tooltip: `${escapeMarkdown(plainError)}\n\n---\n\n${ACTION_BAR}`,
      label: plainError,
    };
  } else {
    view = weeklyStatus(name, reading, options);
  }

  const snapshot = { kind: "exact", tooltip: view.tooltip };
  const unchanged = previous?.kind === "exact" && previous.tooltip === view.tooltip;
  return { ...view, tooltip: unchanged ? null : view.tooltip, snapshot };
}

module.exports = { TRUSTED_COMMANDS, statusView };
