"use strict";

const { fmtPrecise, weeklySchedule } = require("./weekly");

// High-contrast themes can suppress status bar colors. The dot also carries the quota level.
function indicator(rem) {
  if (rem == null) return { dot: "⚪", color: "charts.yellow" };
  if (rem <= 10) return { dot: "🔴", color: "charts.red" };
  if (rem <= 30) return { dot: "🟡", color: "charts.yellow" };
  return { dot: "🟢", color: "charts.green" };
}

function percent(rem) {
  return rem == null ? "—" : `${rem}%`;
}

function compactDuration(seconds, largestUnit = "day") {
  if (seconds == null || seconds < 0) return "?";
  const days = Math.floor(seconds / 86400);
  if (largestUnit === "day" && days) return `${days}d`;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder}m`;
  return remainder ? `${hours}h${remainder}m` : `${hours}h`;
}

function paceTarget({ reset, win }) {
  return win > 0 && reset != null ? Math.max(0, Math.min(100, (reset / win) * 100)) : null;
}

function resetMinute(seconds, nowMs) {
  if (seconds == null) return "unknown";
  if (seconds <= 0) return "soon";
  return Math.round((nowMs + seconds * 1000) / 60000);
}

function localReset(minute, showWeekday = false) {
  if (typeof minute === "string") return minute;
  const date = new Date(minute * 60000);
  const time = { hour: "numeric", minute: "2-digit" };
  return showWeekday
    ? date.toLocaleString(undefined, { weekday: "short", ...time }).replace(",", "")
    : date.toLocaleTimeString(undefined, time);
}

function windowChanged(before, after) {
  if (!before) return true;
  const balanceChanged = before.rem == null || after.rem == null
    ? before.rem !== after.rem : Math.abs(before.rem - after.rem) >= 5;
  const resetChanged = typeof before.minute === "number" && typeof after.minute === "number"
    ? Math.abs(before.minute - after.minute) >= 2 : before.minute !== after.minute;
  return balanceChanged || resetChanged;
}

function twoWindowStatus(name, { five, seven }, fiveFloor, nowMs, previous) {
  const known = [five.rem, seven.rem].filter(rem => rem != null);
  const { dot, color } = indicator(known.length ? Math.min(...known) : null);
  const parts = [`${dot} ${name}`];
  const shortTarget = paceTarget(five);
  const weeklyTarget = paceTarget(seven);
  if (five.rem == null || five.rem <= fiveFloor || (shortTarget != null && five.rem < shortTarget - 12)) {
    parts.push(`⏱ ${percent(five.rem)} (${compactDuration(five.reset, "hour")})`);
  }
  // A 15-point margin absorbs normal early-week usage when the linear target is close to 100%.
  if (seven.rem == null || seven.rem <= 25 || (weeklyTarget != null && seven.rem < weeklyTarget - 15) ||
      (weeklyTarget != null && weeklyTarget <= 100 * (2 / 7) && seven.rem >= 50)) {
    parts.push(`🗓 ${percent(seven.rem)} (${compactDuration(seven.reset)})`);
  }
  const text = parts.join("  ");
  const snapshot = {
    five: { rem: five.rem, minute: resetMinute(five.reset, nowMs) },
    seven: { rem: seven.rem, minute: resetMinute(seven.reset, nowMs) },
  };
  // VS Code dismisses a hover on assignment (vscode#128887). A one-minute wobble in
  // the rounded API clock and small balance drift should leave a two-window hover open.
  if (!windowChanged(previous?.five, snapshot.five) && !windowChanged(previous?.seven, snapshot.seven)) {
    return { text, color, tooltip: null, snapshot: previous };
  }
  const balance = rem => rem == null ? "—" : `${rem}% left`;
  const tooltip = `${name}\n⏱ 5h: ${balance(five.rem)} · resets ${localReset(snapshot.five.minute)}\n` +
    `🗓 Weekly resets ${localReset(snapshot.seven.minute, true)} (${balance(seven.rem)})`;
  return { text, color, tooltip, snapshot };
}

function weeklyStatus(name, data, tol, nowMs, light) {
  const { weekly, resets } = data;
  const { rem, reset } = weekly;
  const { dot, color } = indicator(rem);
  const pct = percent(rem);
  const parts = [`${dot} ${name}  ${pct} (${compactDuration(reset)})`];
  const target = paceTarget(weekly);
  let pace;
  if (target != null && rem != null) {
    const delta = rem - target;
    const rounded = Math.round(delta);
    const signed = rounded > 0 ? `+${rounded}` : rounded < 0 ? `−${Math.abs(rounded)}` : "±0";
    const verdict = delta > tol ? "surplus" : delta < -tol ? "deficit" : "on pace";
    if (verdict !== "on pace") parts.push(`${verdict === "surplus" ? "🧊" : "🔥"}${signed}`);
    pace = `7-day target **${Math.round(target)}% left** · ${verdict} **${rounded ? signed : "0"} pts**`;
  }
  if (resets > 0) parts.push(`↺${resets}`);

  const title = `${name} · ${pct} left`;
  const duration = reset > 0 ? fmtPrecise(reset) : null;
  const refill = duration ? `refills in ${duration}` : reset == null ? "refill time unknown" : "refills soon";
  const heading = `**${title}** · ${duration ? `refills in **${duration}**` : refill}`;
  const budget = rem != null && reset > 0 ? `${(rem / (reset / 86400)).toFixed(1)}%/day` : null;
  const credits = resets == null ? null : `${resets} reset credit${resets === 1 ? "" : "s"}`;
  const details = [budget && `Budget **${budget}**`, credits].filter(Boolean).join(" · ");
  const header = [heading, details].filter(Boolean).join("  \n");
  const tooltip = [header, ...weeklySchedule(data, nowMs, light), pace].filter(Boolean).join("\n\n");
  // A native Markdown tooltip with an embedded image needs a separate spoken label.
  const label = [title, refill, budget && `Budget ${budget}`, credits].filter(Boolean).join(", ");
  return { text: parts.join(" "), color, tooltip, label, markdown: true };
}

function statusView(name, data, { fiveFloor, tol, light }, previous) {
  const nowMs = data.observedAt;
  if (!data.error && !data.weekly) return twoWindowStatus(name, data, fiveFloor, nowMs, previous);
  let view;
  if (data.error) {
    const { dot, color } = indicator(null);
    view = { text: `${dot} ${name} —`, color, tooltip: `${name}: ${data.error}` };
  } else {
    view = weeklyStatus(name, data, tol, nowMs, light);
  }
  const snapshot = view.tooltip;
  return { ...view, tooltip: previous === snapshot ? null : snapshot, snapshot };
}

module.exports = { statusView };
