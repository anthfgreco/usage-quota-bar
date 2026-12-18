"use strict";

const STRIP_DAYS = 7;

function fmtPrecise(seconds) {
  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days >= 1) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours >= 1) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

// Local calendar columns stay aligned across month and daylight-saving transitions.
function localDayNumber(at) {
  const d = new Date(at);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
}

function refillLabel(win) {
  const days = win > 0 ? Math.round(win / 86400) : 7;
  if (days === 7) return "Weekly refill";
  if (days >= 28 && days <= 31) return "Monthly refill";
  return "Quota refill";
}

function weekStrip(events, refill, nowMs, light, labelText) {
  const colors = light
    ? { ink: "#30343a", dim: "#585d62", axis: "#a0a6ad", refill: "#24638f", credit: "#875817", surface: "#ffffff" }
    : { ink: "#e6e7e9", dim: "#bfbdc1", axis: "#71757b", refill: "#91c6ef", credit: "#f2bc73", surface: "#252526" };
  const x = day => 18 + day * 43.5;
  const line = (x1, y1, x2, y2, color, width = 1) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}"/>`;
  const label = (x, y, value, color, weight = 400, size = 12) =>
    `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-weight="${weight}">${value}</text>`;

  const dailyCredits = Array(STRIP_DAYS).fill(0);
  for (const event of events) {
    if (event.kind === "credit" && event.day >= 0 && event.day < STRIP_DAYS) dailyCredits[event.day] += event.count;
  }
  const today = new Date(nowMs);
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const rail = 41;
  const lastDay = STRIP_DAYS - 1;
  const art = [line(x(0), rail, x(lastDay), rail, colors.axis)];
  if (refill) art.push(line(x(0), rail, x(Math.min(refill.day, lastDay)), rail, colors.refill, 2));
  for (let day = 0; day < STRIP_DAYS; day++) {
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
  const hasCredits = dailyCredits.some(count => count > 0);
  const alt = `Seven days from today. Diamond for the ${labelText.toLowerCase()}${hasCredits ? ", circles for credit expiries" : ""}.`;
  return `![${alt}](data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")})`;
}

function creditLabel(count) {
  return count === 1 ? "1 credit expires" : `${count} credits expire`;
}

function weeklySchedule({ weekly, resets, creditExpiries = [] }, nowMs, light) {
  const today = localDayNumber(nowMs);
  const events = [];
  let refill;
  if (weekly.reset > 0) {
    const at = nowMs + weekly.reset * 1000;
    refill = { kind: "refill", at, day: localDayNumber(at) - today };
    events.push(refill);
  }
  if (resets > 0) {
    for (const { at, count } of creditExpiries) {
      if (at > nowMs) events.push({ kind: "credit", at, count, day: localDayNumber(at) - today });
    }
  }
  if (!events.length) return [];
  events.sort((a, b) => a.at - b.at);
  const first = events.find(event => event.kind === "credit");
  const refillText = refillLabel(weekly.win);
  let strip = weekStrip(events, refill, nowMs, light, refillText);
  if (first && refill && (first.at < refill.at || first.day === refill.day)) {
    const seconds = Math.abs(refill.at - first.at) / 1000;
    const gap = seconds < 60 ? "less than 1m" : fmtPrecise(seconds);
    const relation = seconds === 0 ? "at" : `${gap} ${first.at < refill.at ? "before" : "after"}`;
    strip += `  \n${creditLabel(first.count)} **${relation}** the refill.`;
  }

  const date = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const rows = events.map(event => {
    const when = `${event.day >= STRIP_DAYS ? "Later · " : ""}${date.format(event.at)} · ${time.format(event.at)}`;
    if (event.kind === "refill") return `◆ **${when}** ${refillText}`;
    let row = `○ **${when}** ${creditLabel(event.count)}`;
    if (event === first) {
      const left = (event.at - nowMs) / 1000;
      row += left < 2 * 86400 ? ` (${fmtPrecise(left)} left)` : ` (within ${Math.ceil(left / 86400)}d)`;
    }
    return row;
  });
  return [strip, rows.join("  \n")];
}

module.exports = { fmtPrecise, weeklySchedule };
