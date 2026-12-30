// @ts-check
import { record, TelemetryCounter } from './counter.mjs';
import { expire } from './projection.mjs';
export { TelemetryCounter };
import {
  isTelemetryAggregate,
  isTelemetrySubmission,
} from '../../packages/agent-contracts/src/telemetry-metrics.ts';
import {
  checkIpRateLimit,
  checkVersionRateLimit,
  resolveRateLimitPerMinute,
} from './rate-limit.mjs';
import { MAX_BATCH_BYTES, validateTelemetryBatch } from './validation.mjs';

/**
 * @typedef {{
 *   TELEMETRY_DATASET: AnalyticsEngineDataset,
 *   RATE_LIMIT_PER_MINUTE: number,
 *   COUNTERS: DurableObjectNamespace,
 *   DB: D1Database,
 * }} IngestEnv
 */

/**
 * @param {number} status
 * @param {Record<string, unknown>} body
 * @param {Record<string, string>} [extraHeaders]
 */
function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

/**
 * Rejects browser CORS preflights and cross-origin web requests.
 * Native agent-service Node fetch sends no Origin header.
 * @param {Request} request
 */
function isForbiddenBrowserRequest(request) {
  if (request.method === 'OPTIONS') return true;
  const origin = request.headers.get('origin');
  if (origin !== null && origin.trim() !== '') return true;
  const fetchSite = (request.headers.get('sec-fetch-site') ?? '').trim().toLowerCase();
  return fetchSite === 'cross-site';
}

/**
 * Reads the request body up to maxBytes using a streaming counter.
 * Returns null if the body exceeds maxBytes.
 * @param {Request} request
 * @param {number} maxBytes
 * @returns {Promise<Uint8Array | null>}
 */
async function readBoundedBytes(request, maxBytes) {
  const stream = request.body;
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Handles POST /v1/events with strict validation, IP-stripping rate limits, and ingestion.
 * @param {Request} request
 * @param {IngestEnv} env
 */
async function handleIngest(request, env) {
  const mediaType = (request.headers.get('content-type') ?? '')
    .split(';', 1)[0]
    ?.trim()
    .toLowerCase();
  if (mediaType !== 'application/json') {
    return jsonResponse(415, { error: 'unsupported_media_type' });
  }

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const trimmed = contentLength.trim();
    if (!/^\d+$/.test(trimmed)) return jsonResponse(400, { error: 'invalid_content_length' });
    if (Number(trimmed) > MAX_BATCH_BYTES) return jsonResponse(413, { error: 'payload_too_large' });
  }

  // Read client IP transiently only to compute non-reversible salted bucket hashes.
  const transientClientIp = request.headers.get('cf-connecting-ip') ?? '';
  const limitPerMinute = resolveRateLimitPerMinute(env.RATE_LIMIT_PER_MINUTE);
  const ipRateLimit = await checkIpRateLimit(transientClientIp, limitPerMinute);
  if (!ipRateLimit.allowed) {
    return jsonResponse(
      429,
      { error: 'rate_limited' },
      { 'retry-after': String(ipRateLimit.retryAfterSeconds) },
    );
  }

  const bytes = await readBoundedBytes(request, MAX_BATCH_BYTES);
  if (bytes === null) return jsonResponse(413, { error: 'payload_too_large' });
  if (bytes.byteLength === 0) return jsonResponse(400, { error: 'empty_body' });

  /** @type {unknown} */
  let parsed;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    parsed = JSON.parse(text);
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }

  if (isTelemetrySubmission(parsed)) {
    try {
      await record(env.COUNTERS, parsed);
      return jsonResponse(202, { ok: true });
    } catch {
      return jsonResponse(503, { error: 'temporarily_unavailable' }, { 'retry-after': '30' });
    }
  }

  // v2 has no event timeline, token, country, version dimensions or external mirror.
  // Split the histogram into independently queryable buckets. Never persist request metadata.
  if (isTelemetryAggregate(parsed)) {
    // Legacy clients have no retry key. Count only their volume in the migration health view.
    try {
      await record(env.COUNTERS, null);
    } catch {
      return jsonResponse(503, { error: 'temporarily_unavailable' }, { 'retry-after': '30' });
    }
    const { kind, metric, counts } = parsed;
    for (const [bucket, count] of Object.entries(counts)) {
      env.TELEMETRY_DATASET.writeDataPoint({
        // Separate histogram buckets and keep the contribution identical within each sampling key.
        indexes: [`${metric}/${bucket}/${count}`],
        blobs: [kind, metric, bucket],
        doubles: [2, count],
      });
    }
    return jsonResponse(202, { ok: true });
  }

  const validation = validateTelemetryBatch(parsed);
  if (!validation.ok) return jsonResponse(400, { error: validation.error });

  const { batch } = validation;
  const firstEvent = batch.events[0];
  if (!firstEvent) return jsonResponse(400, { error: 'invalid_batch_events_length' });

  const versionRateLimit = await checkVersionRateLimit(
    transientClientIp,
    firstEvent.appVersion,
    limitPerMinute,
  );
  if (!versionRateLimit.allowed) {
    return jsonResponse(
      429,
      { error: 'rate_limited' },
      { 'retry-after': String(versionRateLimit.retryAfterSeconds) },
    );
  }

  // Old clients still require the original acknowledgement. Discard identifiers, free-form
  // version strings, precise times and crash metadata even on this compatibility path.
  /** @type {Map<string, {kind:string, event:string, bucket:string, count:number}>} */
  const totals = new Map();
  for (const { kind, event, properties } of batch.events) {
    const processGroup =
      properties.processName === 'Atd'
        ? 'app'
        : properties.processName === 'atd-computer-driver'
          ? 'driver'
          : undefined;
    const dimension =
      properties.status ??
      properties.entry ??
      properties.source ??
      properties.errorCategory ??
      processGroup;
    const bucket = typeof dimension === 'string' ? dimension : 'count';
    const key = [kind, event, bucket].join('/');
    const row = totals.get(key) ?? { kind, event, bucket, count: 0 };
    row.count++;
    totals.set(key, row);
  }
  for (const { kind, event, bucket, count } of totals.values()) {
    env.TELEMETRY_DATASET.writeDataPoint({
      indexes: [event],
      blobs: [kind, event, bucket],
      doubles: [1, count],
    });
  }

  return jsonResponse(202, { ok: true, accepted: batch.events.length });
}

export default {
  /** @param {ScheduledController} _event @param {IngestEnv} env */
  async scheduled(_event, env) {
    await expire(env.DB);
  },

  /**
   * @param {Request} request
   * @param {IngestEnv} env
   */
  async fetch(request, env) {
    if (isForbiddenBrowserRequest(request)) {
      return jsonResponse(403, { error: 'forbidden' });
    }

    const { pathname } = new URL(request.url);
    if (pathname === '/healthz') {
      if (request.method !== 'GET') {
        return jsonResponse(405, { error: 'method_not_allowed' }, { allow: 'GET' });
      }
      return jsonResponse(200, { ok: true });
    }

    if (pathname === '/v1/events') {
      if (request.method !== 'POST') {
        return jsonResponse(405, { error: 'method_not_allowed' }, { allow: 'POST' });
      }
      return handleIngest(request, env);
    }

    return jsonResponse(404, { error: 'not_found' });
  },
};
