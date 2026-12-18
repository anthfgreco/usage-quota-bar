"use strict";

const FIVE_HOURS = 5 * 3600;
const WEEK = 7 * 86400;
// Proto3 encodes unset timestamps as 1970-01-01T00:00:00Z on untouched 100% buckets.
const MIN_VALID_RESET_MS = Date.UTC(2000, 0, 1);

function remaining(used) {
  if (typeof used !== "number" || !Number.isFinite(used)) return null;
  return Math.max(0, Math.min(100, Math.round(100 - used)));
}

function remainingFromFraction(fraction) {
  if (typeof fraction !== "number" || !Number.isFinite(fraction)) return null;
  return Math.max(0, Math.min(100, Math.round(fraction * 100)));
}

function claudeWindow(headers, prefix, win, nowMs) {
  // Claude sends utilization as either a fraction or a percentage, and resets as epoch seconds or RFC 3339.
  const utilization = parseFloat(headers[`${prefix}-utilization`]);
  let used = null;
  if (Number.isFinite(utilization)) {
    used = utilization <= 1 ? utilization * 100 : utilization;
  }

  let reset = null;
  const rawReset = headers[`${prefix}-reset`];
  if (rawReset != null) {
    const trimmed = String(rawReset).trim();
    const seconds = /^\d+$/.test(trimmed)
      ? Number(trimmed) - Math.floor(nowMs / 1000)
      : Math.floor((Date.parse(trimmed) - nowMs) / 1000);
    if (Number.isFinite(seconds)) {
      reset = Math.max(0, seconds);
    }
  }

  return { rem: remaining(used), reset, win };
}

function parseClaudeUsage(headers, status, refreshFailed, nowMs) {
  const five = claudeWindow(headers, "anthropic-ratelimit-unified-5h", FIVE_HOURS, nowMs);
  const seven = claudeWindow(headers, "anthropic-ratelimit-unified-7d", WEEK, nowMs);
  if (five.rem != null || seven.rem != null) {
    return { kind: "twoWindow", five, seven, observedAt: nowMs };
  }
  if (refreshFailed || status === 401) {
    return { kind: "error", error: "token expired — open Claude Code to re-auth" };
  }
  return { kind: "error", error: `no quota headers (HTTP ${status})` };
}

function codexWindow(raw, defaultWindow) {
  return {
    rem: remaining(raw?.used_percent),
    reset: raw?.reset_after_seconds ?? null,
    win: raw?.limit_window_seconds || defaultWindow,
  };
}

function parseCodexUsage(body, status, nowMs) {
  const limits = body?.rate_limit || body;
  const primary = limits?.primary_window;
  const secondary = limits?.secondary_window;
  if (primary?.used_percent == null && secondary?.used_percent == null) {
    return { kind: "error", error: `no quota windows (HTTP ${status})` };
  }

  // Two-window accounts put the weekly quota in secondary. Weekly-only accounts put it in primary.
  if (secondary) {
    return {
      kind: "twoWindow",
      five: codexWindow(primary, FIVE_HOURS),
      seven: codexWindow(secondary, WEEK),
      observedAt: nowMs,
    };
  }

  const weekly = codexWindow(primary, WEEK);
  if (Number.isFinite(primary.reset_at) && primary.reset_at > 0) {
    weekly.reset = Math.max(0, (primary.reset_at * 1000 - nowMs) / 1000);
  }
  const available = body.rate_limit_reset_credits?.available_count;
  const credits = typeof available === "number" ? { available, expiries: [] } : null;
  return { kind: "weekly", weekly, five: null, credits, observedAt: nowMs };
}

function parseCreditExpiries(body, nowMs) {
  const byTime = new Map();
  const list = Array.isArray(body?.credits) ? body.credits : [];
  for (const credit of list) {
    if (credit?.status !== "available" || typeof credit.expires_at !== "string") continue;
    const at = Date.parse(credit.expires_at);
    if (at > nowMs) {
      byTime.set(at, (byTime.get(at) || 0) + 1);
    }
  }
  return Array.from(byTime, ([at, count]) => ({ at, count })).sort((a, b) => a.at - b.at);
}

function isGeminiPool(name) {
  return name.toLowerCase().includes("gemini") && !/\d/.test(name);
}

function antigravityCadence(bucket) {
  if (typeof bucket.window === "string" && bucket.window.trim()) {
    const win = bucket.window.trim().toLowerCase();
    if (win === "weekly" || win === "7d") return "weekly";
    if (win === "5h" || win === "5-hour") return "five";
    return "other";
  }
  const label = `${bucket.id || ""} ${bucket.name || ""}`.toLowerCase().replace(/[_-]+/g, " ");
  if (/\b(weekly|7d|week)\b/.test(label)) return "weekly";
  if (/\b(5h|5 hour|five hour|session)\b/.test(label)) return "five";
  return "other";
}

function antigravityResetSeconds(rawReset, nowMs) {
  if (typeof rawReset !== "string" || !rawReset.trim()) return null;
  const at = Date.parse(rawReset);
  if (!Number.isFinite(at) || at < MIN_VALID_RESET_MS) return null;
  return Math.max(0, (at - nowMs) / 1000);
}

function parseAntigravityUsage(body, nowMs) {
  if (!body || typeof body !== "object" || !body.command) {
    return { kind: "error", error: "invalid Antigravity usage response" };
  }
  if ((body.status && body.status !== "SUCCESS") || body.command.name !== "usage") {
    return { kind: "error", error: "unsuccessful Antigravity usage report" };
  }

  const rawGroups = Array.isArray(body.command.data?.groups) ? body.command.data.groups : [];
  let chosen = null;
  const infoNames = [];

  for (const rawGroup of rawGroups) {
    if (!rawGroup || typeof rawGroup !== "object") continue;
    const groupName = typeof rawGroup.name === "string" ? rawGroup.name.trim() : "";
    const buckets = Array.isArray(rawGroup.buckets) ? rawGroup.buckets : [];
    let weekly = null;
    let five = null;

    for (const bucket of buckets) {
      if (!bucket || typeof bucket !== "object" || bucket.disabled) continue;
      const rem = remainingFromFraction(bucket.remaining_fraction);
      if (rem == null) continue;
      const reset = antigravityResetSeconds(bucket.reset_time, nowMs);
      const cadence = antigravityCadence(bucket);
      if (cadence === "weekly" && !weekly) {
        weekly = { rem, reset, win: WEEK };
      } else if (cadence === "five" && !five) {
        five = { rem, reset, win: FIVE_HOURS };
      }
    }

    if (weekly || five) {
      const preferred = isGeminiPool(groupName);
      if (!chosen || preferred) {
        chosen = { weekly, five };
        if (preferred) break;
      }
    } else if (groupName) {
      infoNames.push(groupName);
    }
  }

  if (!chosen) {
    const message =
      infoNames.length > 0
        ? `${infoNames.join(", ")} (no percentage quota)`
        : "no quota windows available";
    return { kind: "error", error: message };
  }
  if (chosen.weekly) {
    return {
      kind: "weekly",
      weekly: chosen.weekly,
      five: chosen.five,
      credits: null,
      observedAt: nowMs,
    };
  }
  return { kind: "twoWindow", five: chosen.five, seven: null, observedAt: nowMs };
}

module.exports = { parseAntigravityUsage, parseClaudeUsage, parseCodexUsage, parseCreditExpiries };
