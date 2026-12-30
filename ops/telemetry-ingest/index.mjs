// @ts-check
import {
  checkIpRateLimit,
  checkVersionRateLimit,
  resolveRateLimitPerMinute,
} from './rate-limit.mjs';
import { MAX_BATCH_BYTES, validateTelemetryBatch } from './validation.mjs';

const COUNTRY_RE = /^[A-Z]{2}$/;
const POSTHOG_TIMEOUT_MS = 5_000;

/**
 * @typedef {{
 *   TELEMETRY_DATASET: AnalyticsEngineDataset,
 *   RATE_LIMIT_PER_MINUTE: number,
 *   POSTHOG_EU_HOST: string,
 *   POSTHOG_PROJECT_API_KEY?: string,
 * }} IngestEnv
 */
/** @typedef {import('./validation.mjs').ValidatedTelemetryBatch} ValidatedTelemetryBatch */
/** @typedef {import('./validation.mjs').ValidatedTelemetryRecord} ValidatedTelemetryRecord */
/** @typedef {import('./validation.mjs').TelemetryCrashFrame} TelemetryCrashFrame */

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
 * Extracts a strict 2-letter uppercase ISO country code from Cloudflare metadata.
 * @param {Request} request
 */
function extractCountry(request) {
  const cf = /** @type {{ country?: unknown } | undefined} */ (request.cf);
  return typeof cf?.country === 'string' && COUNTRY_RE.test(cf.country) ? cf.country : 'XX';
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

/** @param {unknown} value */
function asString(value) {
  return typeof value === 'string' ? value : '';
}

/** @param {ValidatedTelemetryRecord} record */
function extractCrashFrames(record) {
  if (record.event !== 'crash.ips_summary' || !Array.isArray(record.properties.frames)) {
    return /** @type {TelemetryCrashFrame[]} */ ([]);
  }
  return /** @type {TelemetryCrashFrame[]} */ (record.properties.frames);
}

/**
 * Builds the Analytics Engine data point matching the documented SQL column layout.
 * @param {ValidatedTelemetryRecord} record
 * @param {string} sentAt
 * @param {string} country
 * @returns {AnalyticsEngineDataPoint}
 */
function toAnalyticsDataPoint(record, sentAt, country) {
  const props = record.properties;
  const frames = extractCrashFrames(record);
  const topFrame = frames[0];
  const packedFrames = frames
    .map((f) => `${f.frameIndex}:${f.imageName}:${f.imageUuid}:${f.imageOffset}`)
    .join(';');

  const dim1 =
    asString(props.triggerKind) ||
    asString(props.entry) ||
    asString(props.source) ||
    asString(props.surface) ||
    asString(props.processName);
  const dim2 = asString(props.status) || asString(props.exceptionType);
  const dim3 = asString(props.errorCategory) || asString(props.signal);
  const dim4 = asString(props.durationBucket) || asString(props.terminationNamespace);
  const terminationCode = typeof props.terminationCode === 'number' ? props.terminationCode : -1;

  return {
    indexes: [record.dailyToken ?? record.kind],
    blobs: [
      record.kind, // blob1: kind
      record.event, // blob2: event
      record.appVersion, // blob3: appVersion
      record.buildVersion, // blob4: buildVersion
      record.osVersion, // blob5: osVersion
      record.arch, // blob6: arch
      record.language, // blob7: language
      country, // blob8: country (ISO-2 or XX)
      record.dailyToken ?? '', // blob9: dailyToken (usage only)
      record.timestamp, // blob10: event timestamp
      record.id, // blob11: event id
      dim1, // blob12: triggerKind / entry / source / surface / processName
      dim2, // blob13: status / exceptionType
      dim3, // blob14: errorCategory / signal
      dim4, // blob15: durationBucket / terminationNamespace
      asString(props.reportId), // blob16: crash reportId
      topFrame?.imageName ?? '', // blob17: top allowlisted imageName
      topFrame?.imageUuid ?? '', // blob18: top allowlisted imageUuid
      packedFrames, // blob19: compact frame list
      sentAt, // blob20: batch sentAt
    ],
    doubles: [
      record.schemaVersion, // double1: schemaVersion
      1, // double2: event count
      topFrame?.imageOffset ?? 0, // double3: top allowlisted imageOffset
      frames.length, // double4: allowlisted frame count
      record.event === 'crash.ips_summary' ? terminationCode : 0, // double5: terminationCode
      topFrame?.frameIndex ?? -1, // double6: top frameIndex
    ],
  };
}

/**
 * Optionally mirrors validated events to PostHog EU with IP explicitly stripped.
 * @param {IngestEnv} env
 * @param {ValidatedTelemetryBatch} batch
 * @param {string} country
 */
async function mirrorToPostHogEu(env, batch, country) {
  const host = typeof env.POSTHOG_EU_HOST === 'string' ? env.POSTHOG_EU_HOST.trim() : '';
  const apiKey =
    typeof env.POSTHOG_PROJECT_API_KEY === 'string' ? env.POSTHOG_PROJECT_API_KEY.trim() : '';
  if (!host || !apiKey || !host.startsWith('https://')) return;

  const endpoint = `${host.replace(/\/+$/, '')}/batch/`;
  const payload = {
    api_key: apiKey,
    historical_migration: false,
    batch: batch.events.map((record) => ({
      event: record.event,
      distinct_id: record.dailyToken ?? `anon_${record.kind}`,
      timestamp: record.timestamp,
      properties: {
        ...record.properties,
        $ip: null,
        $process_person_profile: false,
        person_profiles: 'never',
        telemetry_kind: record.kind,
        schema_version: record.schemaVersion,
        event_id: record.id,
        app_version: record.appVersion,
        build_version: record.buildVersion,
        os_version: record.osVersion,
        arch: record.arch,
        language: record.language,
        country,
      },
    })),
  };

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(POSTHOG_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (!response.ok) {
      console.error(JSON.stringify({ event: 'posthog_mirror_failed', status: response.status }));
    }
  } catch {
    console.error(JSON.stringify({ event: 'posthog_mirror_error' }));
  }
}

/**
 * Handles POST /v1/events with strict validation, IP-stripping rate limits, and ingestion.
 * @param {Request} request
 * @param {IngestEnv} env
 * @param {ExecutionContext} ctx
 */
async function handleIngest(request, env, ctx) {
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

  const country = extractCountry(request);
  for (const record of batch.events) {
    env.TELEMETRY_DATASET.writeDataPoint(toAnalyticsDataPoint(record, batch.sentAt, country));
  }

  if (env.POSTHOG_EU_HOST && env.POSTHOG_PROJECT_API_KEY) {
    ctx.waitUntil(mirrorToPostHogEu(env, batch, country));
  }

  return jsonResponse(202, { ok: true, accepted: batch.events.length });
}

export default {
  /**
   * @param {Request} request
   * @param {IngestEnv} env
   * @param {ExecutionContext} ctx
   */
  async fetch(request, env, ctx) {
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
      return handleIngest(request, env, ctx);
    }

    return jsonResponse(404, { error: 'not_found' });
  },
};
