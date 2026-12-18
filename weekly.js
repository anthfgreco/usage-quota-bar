"use strict";

const STRIP_DAYS = 7;
const SECONDS_PER_DAY = 86400;
const MS_PER_DAY = 86400000;
const PRECISE_EXPIRY_WINDOW_SECONDS = 2 * SECONDS_PER_DAY;
const EN_SPACE = "\u2002";

const STRIP_THEMES = {
  light: {
    ink: "#30343a",
    dim: "#585d62",
    axis: "#a0a6ad",
    refill: "#24638f",
    credit: "#875817",
    surface: "#ffffff",
  },
  dark: {
    ink: "#e6e7e9",
    dim: "#bfbdc1",
    axis: "#71757b",
    refill: "#91c6ef",
    credit: "#f2bc73",
    surface: "#252526",
  },
};

const STRIP_LAYOUT = {
  width: 298,
  height: 52,
  stackedHeight: 68,
  firstColX: 18,
  colStep: 43.5,
  railY: 41,
  weekdayY: 12,
  dateY: 28,
  tickHalf: 3,
  diamondRadius: 6,
  stackOffsetY: 16,
  stackStemTopOffset: 5,
  ringRadius: 6.7,
  wideRingRadius: 9.5,
  ringStrokeWidth: 1.6,
  countOffsetY: 3.5,
  labelFontSize: 12,
  countFontSize: 10.5,
};

function formatDuration(seconds) {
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
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY;
}

function refillLabel(windowDays) {
  if (windowDays === 7) return "Weekly refill";
  if (windowDays >= 28 && windowDays <= 31) return "Monthly refill";
  return "Quota refill";
}

function creditExpiryLabel(count) {
  return count === 1 ? "1 credit expires" : `${count} credits expire`;
}

function svgLine(x1, y1, x2, y2, color, width = 1) {
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}"/>`;
}

function svgText(x, y, value, color, weight = 400, size = STRIP_LAYOUT.labelFontSize) {
  return `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-weight="${weight}">${value}</text>`;
}

function columnX(day) {
  return STRIP_LAYOUT.firstColX + day * STRIP_LAYOUT.colStep;
}

function weekStrip({ dailyCredits, refillDay, nowMs, light, refillText }) {
  const colors = light ? STRIP_THEMES.light : STRIP_THEMES.dark;
  const today = new Date(nowMs);
  const weekdayFormatter = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const { railY, tickHalf, diamondRadius } = STRIP_LAYOUT;
  const lastDay = STRIP_DAYS - 1;

  const art = [svgLine(columnX(0), railY, columnX(lastDay), railY, colors.axis)];
  if (refillDay != null) {
    const progressEnd = Math.min(refillDay, lastDay);
    art.push(svgLine(columnX(0), railY, columnX(progressEnd), railY, colors.refill, 2));
  }

  for (let day = 0; day < STRIP_DAYS; day++) {
    const isToday = day === 0;
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + day);
    const cx = columnX(day);
    const weekdayText = isToday ? "Today" : weekdayFormatter.format(date);
    const weekdayColor = isToday ? colors.ink : colors.dim;
    const weekdayWeight = isToday ? 600 : 400;
    const tickColor = isToday ? colors.refill : colors.axis;

    art.push(svgText(cx, STRIP_LAYOUT.weekdayY, weekdayText, weekdayColor, weekdayWeight));
    art.push(svgText(cx, STRIP_LAYOUT.dateY, date.getDate(), colors.ink, 600));
    art.push(svgLine(cx, railY - tickHalf, cx, railY + tickHalf, tickColor));

    const isRefillDay = day === refillDay;
    if (isRefillDay) {
      art.push(
        `<path fill="${colors.refill}" d="M ${cx} ${railY - diamondRadius} l ${diamondRadius} ${diamondRadius} ${-diamondRadius} ${diamondRadius} ${-diamondRadius} ${-diamondRadius} z"/>`,
      );
    }

    const creditCount = dailyCredits[day];
    if (!creditCount) continue;

    const cy = isRefillDay ? railY + STRIP_LAYOUT.stackOffsetY : railY;
    if (isRefillDay) {
      art.push(svgLine(cx, railY + STRIP_LAYOUT.stackStemTopOffset, cx, cy, colors.axis));
    }
    const radius = creditCount > 9 ? STRIP_LAYOUT.wideRingRadius : STRIP_LAYOUT.ringRadius;
    art.push(
      `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${colors.surface}" stroke="${colors.credit}" stroke-width="${STRIP_LAYOUT.ringStrokeWidth}"/>`,
    );
    if (creditCount > 1) {
      const badge = creditCount > 99 ? "99+" : creditCount;
      art.push(
        svgText(
          cx,
          cy + STRIP_LAYOUT.countOffsetY,
          badge,
          colors.ink,
          600,
          STRIP_LAYOUT.countFontSize,
        ),
      );
    }
  }

  const hasStackedCredit =
    refillDay != null && refillDay >= 0 && refillDay < STRIP_DAYS && dailyCredits[refillDay] > 0;
  const height = hasStackedCredit ? STRIP_LAYOUT.stackedHeight : STRIP_LAYOUT.height;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${STRIP_LAYOUT.width}" height="${height}" font-family="Segoe UI, sans-serif" text-anchor="middle">${art.join("")}</svg>`;

  const hasCredits = dailyCredits.some((count) => count > 0);
  const legend = [];
  if (refillDay != null) legend.push(`diamond for the ${refillText.toLowerCase()}`);
  if (hasCredits) legend.push("circles for credit expiries");
  const legendText = legend.join(", ");
  const alt = legendText
    ? `Seven days from today. ${legendText[0].toUpperCase()}${legendText.slice(1)}.`
    : "Seven days from today.";

  return `![${alt}](data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")})`;
}

function formatCreditCallout(firstCredit, refill) {
  const seconds = Math.abs(refill.at - firstCredit.at) / 1000;
  let relation;
  if (seconds === 0) {
    relation = "at";
  } else {
    const gap = seconds < 60 ? "less than 1m" : formatDuration(seconds);
    const direction = firstCredit.at < refill.at ? "before" : "after";
    relation = `${gap} ${direction}`;
  }
  return `${creditExpiryLabel(firstCredit.count)} **${relation}** the refill.`;
}

function weeklySchedule({ refillSeconds, windowDays, creditExpiries = [], nowMs, light }) {
  const today = localDayNumber(nowMs);
  const events = [];
  let refill = null;
  if (refillSeconds != null && refillSeconds > 0) {
    const at = nowMs + refillSeconds * 1000;
    refill = { kind: "refill", at, day: localDayNumber(at) - today };
    events.push(refill);
  }
  for (const { at, count } of creditExpiries) {
    if (at > nowMs) {
      events.push({ kind: "credit", at, count, day: localDayNumber(at) - today });
    }
  }
  if (!events.length) return null;

  events.sort((a, b) => a.at - b.at);
  const dailyCredits = Array(STRIP_DAYS).fill(0);
  for (const event of events) {
    if (event.kind === "credit" && event.day >= 0 && event.day < STRIP_DAYS) {
      dailyCredits[event.day] += event.count;
    }
  }

  const refillText = refillLabel(windowDays);
  const strip = weekStrip({
    dailyCredits,
    refillDay: refill ? refill.day : null,
    nowMs,
    light,
    refillText,
  });

  const firstCredit = events.find((event) => event.kind === "credit");
  let stripBlock = strip;
  if (firstCredit && refill && (firstCredit.at < refill.at || firstCredit.day === refill.day)) {
    stripBlock = `${strip}  \n${formatCreditCallout(firstCredit, refill)}`;
  }

  const dateFormatter = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const rows = events.map((event) => {
    const laterPrefix = event.day >= STRIP_DAYS ? "Later · " : "";
    const when = `${laterPrefix}${dateFormatter.format(event.at)} · ${timeFormatter.format(event.at)}`;
    if (event.kind === "refill") {
      return `◆${EN_SPACE}**${when}**${EN_SPACE}${refillText}`;
    }
    let row = `○${EN_SPACE}**${when}**${EN_SPACE}${creditExpiryLabel(event.count)}`;
    if (event === firstCredit) {
      const secondsLeft = (event.at - nowMs) / 1000;
      const countdown =
        secondsLeft < PRECISE_EXPIRY_WINDOW_SECONDS
          ? `${formatDuration(secondsLeft)} left`
          : `within ${Math.ceil(secondsLeft / SECONDS_PER_DAY)}d`;
      row += ` (${countdown})`;
    }
    return row;
  });

  return { stripBlock, deadlines: rows.join("  \n") };
}

module.exports = { formatDuration, weeklySchedule };
