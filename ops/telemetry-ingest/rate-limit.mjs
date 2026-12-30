// @ts-check

const WINDOW_MS = 60_000;
const MAX_BUCKETS = 4096;
const DEFAULT_LIMIT_PER_MINUTE = 60;

/** @typedef {{ windowId: number, count: number }} RateBucket */
/** @typedef {{ allowed: boolean, remaining: number, retryAfterSeconds: number }} RateLimitResult */

/** @type {Uint8Array | null} */
let isolateBootSalt = null;

/** @type {Map<string, RateBucket>} */
const buckets = new Map();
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
 * @param {string} transientClientIp
 * @param {string} appVersion
 * @returns {Promise<string>}
 */
async function hashBucketKey(transientClientIp, appVersion) {
  const salt = getIsolateSalt();
  const payload = new TextEncoder().encode(`${transientClientIp}:${appVersion}`);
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
 * Enforces a bounded in-memory fixed-window rate limit keyed only by a salted hash.
 * @param {string} transientClientIp
 * @param {string} appVersion
 * @param {number} limitPerMinute
 * @param {number} [nowMs]
 * @returns {Promise<RateLimitResult>}
 */
export async function checkRateLimit(
  transientClientIp,
  appVersion,
  limitPerMinute,
  nowMs = Date.now(),
) {
  const limit = resolveRateLimitPerMinute(limitPerMinute);
  const windowId = Math.floor(nowMs / WINDOW_MS);
  const retryAfterSeconds = Math.max(1, Math.ceil(((windowId + 1) * WINDOW_MS - nowMs) / 1000));

  if (windowId !== activeWindow) {
    for (const [key, entry] of buckets) {
      if (entry.windowId < windowId) buckets.delete(key);
    }
    activeWindow = windowId;
  }

  const key = await hashBucketKey(transientClientIp, appVersion);
  const existing = buckets.get(key);
  if (existing && existing.windowId === windowId) {
    if (existing.count >= limit) {
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    existing.count += 1;
    return { allowed: true, remaining: Math.max(0, limit - existing.count), retryAfterSeconds };
  }

  if (!existing && buckets.size >= MAX_BUCKETS) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey !== undefined) buckets.delete(oldestKey);
  }
  buckets.set(key, { windowId, count: 1 });
  return { allowed: true, remaining: Math.max(0, limit - 1), retryAfterSeconds };
}
