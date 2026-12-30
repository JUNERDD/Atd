// @ts-check

const WINDOW_MS = 60_000;
const MAX_BUCKETS = 4096;
const DEFAULT_LIMIT_PER_MINUTE = 60;

/** @typedef {{ windowId: number, count: number }} RateBucket */
/** @typedef {{ allowed: boolean, remaining: number, retryAfterSeconds: number }} RateLimitResult */

/** @type {Uint8Array | null} */
let isolateBootSalt = null;

/** @type {Map<string, RateBucket>} */
const ipBuckets = new Map();
/** @type {Map<string, RateBucket>} */
const versionBuckets = new Map();
let activeWindow = -1;

/**
 * Lazily initializes a random per-isolate salt on the first request.
 * Cloudflare Workers forbids calling crypto.getRandomValues in global scope.
 */
function getIsolateSalt() {
  if (isolateBootSalt === null) {
    isolateBootSalt = new Uint8Array(16);
    crypto.getRandomValues(isolateBootSalt);
  }
  return isolateBootSalt;
}

/**
 * Computes a non-reversible, per-isolate salted SHA-256 prefix for rate limiting.
 * Raw IP bytes are hashed transiently and never retained in memory or logs.
 * @param {string} scope
 * @param {string} material
 * @returns {Promise<string>}
 */
async function hashBucketKey(scope, material) {
  const salt = getIsolateSalt();
  const payload = new TextEncoder().encode(`${scope}:${material}`);
  const combined = new Uint8Array(salt.byteLength + payload.byteLength);
  combined.set(salt, 0);
  combined.set(payload, salt.byteLength);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', combined));
  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += (digest[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Resolves the configured per-minute limit with a safe positive integer fallback.
 * @param {unknown} rawLimit
 * @returns {number}
 */
export function resolveRateLimitPerMinute(rawLimit) {
  const parsed = typeof rawLimit === 'number' ? rawLimit : Number(rawLimit);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LIMIT_PER_MINUTE;
  return Math.floor(parsed);
}

/**
 * Resolves the aggregate per-IP ceiling across all app versions (2x per-version limit).
 * @param {number} limitPerMinute
 * @returns {number}
 */
export function resolveIpRateLimitPerMinute(limitPerMinute) {
  const base = resolveRateLimitPerMinute(limitPerMinute);
  const doubled = base * 2;
  return Number.isSafeInteger(doubled) ? Math.max(doubled, base) : base;
}

/**
 * @param {number} windowId
 */
function sweepExpiredBuckets(windowId) {
  if (windowId === activeWindow) return;
  for (const map of [ipBuckets, versionBuckets]) {
    for (const [key, entry] of map) {
      if (entry.windowId < windowId) map.delete(key);
    }
  }
  activeWindow = windowId;
}

/**
 * @param {Map<string, RateBucket>} map
 * @param {string} key
 * @param {number} limit
 * @param {number} nowMs
 * @returns {RateLimitResult}
 */
function consumeBucket(map, key, limit, nowMs) {
  const windowId = Math.floor(nowMs / WINDOW_MS);
  const retryAfterSeconds = Math.max(1, Math.ceil(((windowId + 1) * WINDOW_MS - nowMs) / 1000));
  sweepExpiredBuckets(windowId);

  const existing = map.get(key);
  if (existing && existing.windowId === windowId) {
    if (existing.count >= limit) {
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    existing.count += 1;
    return { allowed: true, remaining: Math.max(0, limit - existing.count), retryAfterSeconds };
  }

  if (!existing && map.size >= MAX_BUCKETS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { windowId, count: 1 });
  return { allowed: true, remaining: Math.max(0, limit - 1), retryAfterSeconds };
}

/**
 * Enforces the primary per-IP aggregate rate limit keyed by salted `ip:<clientIp>`.
 * Prevents version rotation from bypassing rate limits or evicting other IPs' buckets.
 * @param {string} transientClientIp
 * @param {number} limitPerMinute
 * @param {number} [nowMs]
 * @returns {Promise<RateLimitResult>}
 */
export async function checkIpRateLimit(transientClientIp, limitPerMinute, nowMs = Date.now()) {
  const limit = resolveIpRateLimitPerMinute(limitPerMinute);
  const key = await hashBucketKey('ip', transientClientIp);
  return consumeBucket(ipBuckets, key, limit, nowMs);
}

/**
 * Enforces the post-validation per-(IP, appVersion) rate limit keyed by salted
 * `ver:<clientIp>:<appVersion>`.
 * @param {string} transientClientIp
 * @param {string} appVersion
 * @param {number} limitPerMinute
 * @param {number} [nowMs]
 * @returns {Promise<RateLimitResult>}
 */
export async function checkVersionRateLimit(
  transientClientIp,
  appVersion,
  limitPerMinute,
  nowMs = Date.now(),
) {
  const limit = resolveRateLimitPerMinute(limitPerMinute);
  const key = await hashBucketKey('ver', `${transientClientIp}:${appVersion}`);
  return consumeBucket(versionBuckets, key, limit, nowMs);
}
