"use strict";

const FIVE_HOURS = 5 * 3600;
const WEEK = 7 * 86400;
const MIN_VALID_RESET_MS = Date.UTC(2000, 0, 1);

function remaining(used) {
  return used == null ? null : Math.max(0, Math.round(100 - used));
}

function remainingFromFraction(fraction) {
  if (typeof fraction !== "number" || !Number.isFinite(fraction)) return null;
  return Math.max(0, Math.min(100, Math.round(fraction * 100)));
}

function accountFromJwt(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64").toString("utf8"));
    return payload["https://api.openai.com/auth"]?.chatgpt_account_id || payload.account_id || null;
  } catch {
    return null;
  }
}

function claudeWindow(headers, prefix, win, nowMs) {
  // Claude sends utilization as either a fraction or a percentage, and resets as epoch seconds or RFC 3339.
  const utilization = parseFloat(headers[`${prefix}-utilization`]);
  const used = Number.isFinite(utilization) ? (utilization <= 1 ? utilization * 100 : utilization) : null;
  const raw = headers[`${prefix}-reset`];
  const seconds = /^\d+$/.test(String(raw).trim())
    ? Number(raw) - Math.floor(nowMs / 1000)
    : Math.floor((Date.parse(raw) - nowMs) / 1000);
  const reset = Number.isFinite(seconds) ? Math.max(0, seconds) : null;
  return { rem: remaining(used), reset, win };
}

function parseClaudeUsage(headers, status, refreshFailed, nowMs) {
  const five = claudeWindow(headers, "anthropic-ratelimit-unified-5h", FIVE_HOURS, nowMs);
  const seven = claudeWindow(headers, "anthropic-ratelimit-unified-7d", WEEK, nowMs);
  if (five.rem != null || seven.rem != null) return { five, seven, observedAt: nowMs };
  if (refreshFailed || status === 401) return { error: "token expired — open Claude Code to re-auth" };
  return { error: `no quota headers (HTTP ${status})` };
}

function codexWindow(raw, defaultWindow) {
  return { rem: remaining(raw?.used_percent), reset: raw?.reset_after_seconds ?? null, win: raw?.limit_window_seconds || defaultWindow };
}

function parseCodexUsage(body, status, nowMs) {
  const limits = body?.rate_limit || body;
  const primary = limits?.primary_window || limits?.primaryWindow || body?.primary_window;
  const secondary = limits?.secondary_window || limits?.secondaryWindow || body?.secondary_window;
  if (primary?.used_percent == null && secondary?.used_percent == null)
    return { error: `no quota windows (HTTP ${status})` };

  // Two-window accounts put the weekly quota in secondary. Weekly-only accounts put it in primary.
  if (secondary) return { five: codexWindow(primary, FIVE_HOURS), seven: codexWindow(secondary, WEEK), observedAt: nowMs };
  const weekly = codexWindow(primary, WEEK);
  if (Number.isFinite(primary.reset_at) && primary.reset_at > 0) {
    weekly.reset = Math.max(0, (primary.reset_at * 1000 - nowMs) / 1000);
  }
  const count = body.rate_limit_reset_credits?.available_count;
  return { weekly, resets: typeof count === "number" ? count : null, observedAt: nowMs };
}

function parseCreditExpiries(body, nowMs) {
  const byTime = new Map();
  for (const credit of Array.isArray(body?.credits) ? body.credits : []) {
    if (credit?.status !== "available" || typeof credit.expires_at !== "string") continue;
    const at = Date.parse(credit.expires_at);
    if (at > nowMs) byTime.set(at, (byTime.get(at) || 0) + 1);
  }
  return Array.from(byTime, ([at, count]) => ({ at, count })).sort((a, b) => a.at - b.at);
}

function isGeminiPool(rawName) {
  const title = String(rawName || "").trim();
  return title.toLowerCase().includes("gemini") && !/\d/.test(title);
}

function antigravityCadence(bucket) {
  const explicit = typeof bucket.window === "string" ? bucket.window.trim() : "";
  const candidates = (explicit ? [explicit] : [
    bucket.id, bucket.bucket_id, bucket.bucketId, bucket.name, bucket.display_name, bucket.displayName,
  ]).filter(value => typeof value === "string" && value.trim())
    .map(value => value.trim().toLowerCase().replace(/[_\s]+/g, "-").replace(/(?:-(?:limit|remaining))+$/g, ""));
  const matches = aliases => candidates.some(candidate =>
    aliases.some(alias => candidate === alias || candidate.endsWith(`-${alias}`) || candidate.startsWith(`${alias}-`)));
  if (matches(["5h", "5-hour", "five-hour", "session"])) return "five";
  if (matches(["weekly", "7d", "week"])) return "weekly";
  return "other";
}

function antigravityResetSeconds(rawReset, nowMs) {
  if (typeof rawReset !== "string" || !rawReset.trim()) return null;
  const at = Date.parse(rawReset);
  if (!Number.isFinite(at) || at < MIN_VALID_RESET_MS) return null;
  return Math.max(0, (at - nowMs) / 1000);
}

function parseAntigravityUsage(body, nowMs) {
  if (!body || typeof body !== "object") return { error: "invalid Antigravity usage response" };
  let payload;
  if (body.command) {
    if ((body.status && body.status !== "SUCCESS") || body.command.name !== "usage") {
      return { error: "unsuccessful Antigravity usage report" };
    }
    payload = body.command.data;
  } else if (Array.isArray(body.groups)) {
    payload = body;
  } else {
    return { error: "invalid Antigravity usage response" };
  }

  const rawGroups = Array.isArray(payload?.groups) ? payload.groups : [];
  let chosen = null;
  const infoNames = [];
  for (const rawGroup of rawGroups) {
    if (!rawGroup || typeof rawGroup !== "object") continue;
    const rawName = rawGroup.display_name || rawGroup.displayName || rawGroup.name || "";
    let weekly = null;
    let five = null;
    for (const bucket of Array.isArray(rawGroup.buckets) ? rawGroup.buckets : []) {
      if (!bucket || typeof bucket !== "object" || bucket.disabled) continue;
      const fraction = bucket.remaining_fraction ?? bucket.remainingFraction
        ?? bucket.remaining?.remaining_fraction ?? bucket.remaining?.remainingFraction
        ?? (bucket.remaining?.case === "remainingFraction" ? bucket.remaining.value : undefined);
      const rem = remainingFromFraction(fraction);
      if (rem == null) continue;
      const reset = antigravityResetSeconds(bucket.reset_time ?? bucket.resetTime, nowMs);
      const cadence = antigravityCadence(bucket);
      if (cadence === "weekly" && !weekly) weekly = { rem, reset, win: WEEK };
      else if (cadence === "five" && !five) five = { rem, reset, win: FIVE_HOURS };
    }
    if (weekly || five) {
      if (!chosen || isGeminiPool(rawName)) {
        chosen = { weekly, five };
        if (isGeminiPool(rawName)) break;
      }
    } else if (rawName.trim()) {
      infoNames.push(rawName.trim());
    }
  }

  if (!chosen) {
    return { error: infoNames.length ? `${infoNames.join(", ")} (no percentage quota)` : "no quota windows available" };
  }
  if (chosen.weekly) return { weekly: chosen.weekly, five: chosen.five, resets: null, observedAt: nowMs };
  return { five: chosen.five, seven: { rem: null, reset: null, win: WEEK }, observedAt: nowMs };
}

module.exports = { accountFromJwt, parseAntigravityUsage, parseClaudeUsage, parseCodexUsage, parseCreditExpiries };
