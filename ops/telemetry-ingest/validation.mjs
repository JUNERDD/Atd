// @ts-check
import {
  ALLOWED_IMAGES,
  ARCHES,
  BASE_RECORD_KEYS,
  BATCH_KEYS,
  CODE_TOKEN_RE,
  CRASH_FRAME_KEYS,
  CRASH_PROCESSES,
  DAILY_TOKEN_RE,
  DURATION_BUCKETS,
  ERROR_CAPTURED_KEYS,
  ERROR_CATEGORIES,
  EVENT_ID_RE,
  IMAGE_UUID_RE,
  IPS_SUMMARY_KEYS,
  LANGUAGES,
  MAX_BATCH_EVENTS,
  MAX_CRASH_FRAMES,
  MAX_FRAME_INDEX,
  MAX_IMAGE_OFFSET,
  NON_EMPTY_ERROR_CATEGORIES,
  PANEL_ENTRIES,
  PANEL_OPENED_KEYS,
  PLUGIN_INSTALLED_KEYS,
  PLUGIN_SOURCES,
  REPORT_ID_RE,
  SENSITIVE_EXACT_SUBSTRINGS,
  SENSITIVE_LOWER_SUBSTRINGS,
  SURFACES,
  TASK_FINISHED_KEYS,
  TASK_STATUSES,
  TIMESTAMP_RE,
  TRIGGER_KINDS,
  USAGE_RECORD_KEYS,
  VERSION_RE,
} from './contract.mjs';

export { MAX_BATCH_BYTES, MAX_BATCH_EVENTS } from './contract.mjs';

const MAX_SCAN_DEPTH = 10;

/** @typedef {import('./contract.mjs').TelemetryCrashFrame} TelemetryCrashFrame */
/** @typedef {import('./contract.mjs').ValidatedTelemetryRecord} ValidatedTelemetryRecord */
/** @typedef {import('./contract.mjs').ValidatedTelemetryBatch} ValidatedTelemetryBatch */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @param {Record<string, unknown>} obj @param {Set<string>} allowed @param {Iterable<string>} required */
function hasOnlyAllowedKeys(obj, allowed, required) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false;
  }
  for (const key of required) {
    if (!Object.hasOwn(obj, key)) return false;
  }
  return true;
}

/** @param {unknown} value @param {RegExp} pattern @returns {value is string} */
function isMatchingString(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

/** @param {unknown} value @param {Set<string>} allowed @returns {value is string} */
function isAllowedEnum(value, allowed) {
  return typeof value === 'string' && allowed.has(value);
}

/** @param {unknown} value @returns {value is string} */
function isValidUtcTimestamp(value) {
  if (typeof value !== 'string' || !TIMESTAMP_RE.test(value)) return false;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().startsWith(value.slice(0, 19));
}

/** @param {string} value */
function isSensitiveString(value) {
  const lower = value.toLowerCase();
  for (const token of SENSITIVE_LOWER_SUBSTRINGS) {
    if (lower.includes(token)) return true;
  }
  for (const token of SENSITIVE_EXACT_SUBSTRINGS) {
    if (value.includes(token)) return true;
  }
  return false;
}

/**
 * Defense-in-depth scan over all strings (values and keys) in the parsed payload.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {boolean}
 */
export function containsSensitiveString(value, depth = 0) {
  if (depth > MAX_SCAN_DEPTH) return true;
  if (typeof value === 'string') return isSensitiveString(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsSensitiveString(item, depth + 1)) return true;
    }
    return false;
  }
  if (isPlainObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (isSensitiveString(key) || containsSensitiveString(entry, depth + 1)) return true;
    }
  }
  return false;
}

/**
 * Extracts a safe version hint for rate-limit bucketing before full validation.
 * @param {unknown} payload
 * @returns {string}
 */
export function extractAppVersionHint(payload) {
  if (!isPlainObject(payload) || !Array.isArray(payload.events) || payload.events.length === 0) {
    return 'unknown';
  }
  const first = payload.events[0];
  if (isPlainObject(first) && isMatchingString(first.appVersion, VERSION_RE)) {
    return first.appVersion;
  }
  return 'unknown';
}

/** @param {unknown} value */
function validateCrashFrame(value) {
  if (!isPlainObject(value) || !hasOnlyAllowedKeys(value, CRASH_FRAME_KEYS, CRASH_FRAME_KEYS)) {
    return false;
  }
  const { frameIndex, imageName, imageUuid, imageOffset } = value;
  return (
    typeof frameIndex === 'number' &&
    Number.isInteger(frameIndex) &&
    frameIndex >= 0 &&
    frameIndex <= MAX_FRAME_INDEX &&
    isAllowedEnum(imageName, ALLOWED_IMAGES) &&
    isMatchingString(imageUuid, IMAGE_UUID_RE) &&
    typeof imageOffset === 'number' &&
    Number.isInteger(imageOffset) &&
    imageOffset >= 0 &&
    imageOffset <= MAX_IMAGE_OFFSET
  );
}

/** @param {Record<string, unknown>} props */
function validateIpsSummaryProperties(props) {
  if (!hasOnlyAllowedKeys(props, IPS_SUMMARY_KEYS, ['reportId', 'processName', 'frames'])) {
    return false;
  }
  if (
    !isMatchingString(props.reportId, REPORT_ID_RE) ||
    !isAllowedEnum(props.processName, CRASH_PROCESSES)
  ) {
    return false;
  }
  if (
    Object.hasOwn(props, 'exceptionType') &&
    !isMatchingString(props.exceptionType, CODE_TOKEN_RE)
  ) {
    return false;
  }
  if (Object.hasOwn(props, 'signal') && !isMatchingString(props.signal, CODE_TOKEN_RE)) {
    return false;
  }
  if (
    Object.hasOwn(props, 'terminationNamespace') &&
    !isMatchingString(props.terminationNamespace, CODE_TOKEN_RE)
  ) {
    return false;
  }
  if (
    Object.hasOwn(props, 'terminationCode') &&
    (typeof props.terminationCode !== 'number' || !Number.isSafeInteger(props.terminationCode))
  ) {
    return false;
  }
  return (
    Array.isArray(props.frames) &&
    props.frames.length <= MAX_CRASH_FRAMES &&
    props.frames.every(validateCrashFrame)
  );
}

/** @param {'usage' | 'crash'} kind @param {string} event @param {Record<string, unknown>} props */
function validateEventProperties(kind, event, props) {
  if (kind === 'usage') {
    if (
      event === 'app.session_started' ||
      event === 'shell.started' ||
      event === 'onboarding.completed'
    ) {
      return Object.keys(props).length === 0;
    }
    if (event === 'panel.opened') {
      return (
        hasOnlyAllowedKeys(props, PANEL_OPENED_KEYS, PANEL_OPENED_KEYS) &&
        isAllowedEnum(props.entry, PANEL_ENTRIES)
      );
    }
    if (event === 'task.finished') {
      return (
        hasOnlyAllowedKeys(props, TASK_FINISHED_KEYS, TASK_FINISHED_KEYS) &&
        isAllowedEnum(props.triggerKind, TRIGGER_KINDS) &&
        isAllowedEnum(props.status, TASK_STATUSES) &&
        isAllowedEnum(props.errorCategory, ERROR_CATEGORIES) &&
        isAllowedEnum(props.durationBucket, DURATION_BUCKETS)
      );
    }
    if (event === 'plugin.installed') {
      return (
        hasOnlyAllowedKeys(props, PLUGIN_INSTALLED_KEYS, PLUGIN_INSTALLED_KEYS) &&
        isAllowedEnum(props.source, PLUGIN_SOURCES)
      );
    }
    return false;
  }

  if (event === 'shell.webcontent_recovered') return Object.keys(props).length === 0;
  if (event === 'error.captured') {
    return (
      hasOnlyAllowedKeys(props, ERROR_CAPTURED_KEYS, ERROR_CAPTURED_KEYS) &&
      isAllowedEnum(props.surface, SURFACES) &&
      isAllowedEnum(props.errorCategory, NON_EMPTY_ERROR_CATEGORIES)
    );
  }
  if (event === 'crash.ips_summary') return validateIpsSummaryProperties(props);
  return false;
}

/** @param {unknown} value @returns {ValidatedTelemetryRecord | null} */
function validateRecord(value) {
  if (!isPlainObject(value)) return null;
  const kind = value.kind;
  if (kind !== 'usage' && kind !== 'crash') return null;

  const allowedKeys = kind === 'usage' ? USAGE_RECORD_KEYS : BASE_RECORD_KEYS;
  if (!hasOnlyAllowedKeys(value, allowedKeys, BASE_RECORD_KEYS)) return null;
  if (value.schemaVersion !== 1) return null;
  if (
    !isMatchingString(value.id, EVENT_ID_RE) ||
    !isValidUtcTimestamp(value.timestamp) ||
    !isMatchingString(value.appVersion, VERSION_RE) ||
    !isMatchingString(value.buildVersion, VERSION_RE) ||
    !isMatchingString(value.osVersion, VERSION_RE) ||
    !isAllowedEnum(value.arch, ARCHES) ||
    !isAllowedEnum(value.language, LANGUAGES) ||
    typeof value.event !== 'string' ||
    !isPlainObject(value.properties)
  ) {
    return null;
  }
  if (Object.hasOwn(value, 'dailyToken') && !isMatchingString(value.dailyToken, DAILY_TOKEN_RE)) {
    return null;
  }
  if (!validateEventProperties(kind, value.event, value.properties)) return null;
  return /** @type {ValidatedTelemetryRecord} */ (value);
}

/**
 * Strictly validates a parsed TelemetryExportBatch payload against the frozen contract.
 * @param {unknown} payload
 * @returns {{ ok: true, batch: ValidatedTelemetryBatch } | { ok: false, error: string }}
 */
export function validateTelemetryBatch(payload) {
  if (containsSensitiveString(payload)) {
    return { ok: false, error: 'sensitive_content_rejected' };
  }
  if (!isPlainObject(payload) || !hasOnlyAllowedKeys(payload, BATCH_KEYS, BATCH_KEYS)) {
    return { ok: false, error: 'invalid_batch_envelope' };
  }
  if (payload.schemaVersion !== 1 || !isValidUtcTimestamp(payload.sentAt)) {
    return { ok: false, error: 'invalid_batch_metadata' };
  }
  if (
    !Array.isArray(payload.events) ||
    payload.events.length < 1 ||
    payload.events.length > MAX_BATCH_EVENTS
  ) {
    return { ok: false, error: 'invalid_batch_events_length' };
  }

  /** @type {ValidatedTelemetryRecord[]} */
  const events = [];
  for (const item of payload.events) {
    const validated = validateRecord(item);
    if (!validated) return { ok: false, error: 'invalid_event_record' };
    events.push(validated);
  }
  return {
    ok: true,
    batch: {
      schemaVersion: 1,
      sentAt: payload.sentAt,
      events,
    },
  };
}
