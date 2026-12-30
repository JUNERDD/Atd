/** Dependency-free so both the service and the ingest Worker enforce the same closed catalog. */
export const TELEMETRY_KINDS = ['usage', 'performance', 'advanced', 'crash'] as const;
export type TelemetryKind = (typeof TELEMETRY_KINDS)[number];

export const TELEMETRY_TIME_BUCKETS = [
  'under_250ms',
  '250ms_to_1s',
  '1s_to_5s',
  '5s_to_30s',
  '30s_to_2m',
  'over_2m',
] as const;
const result = ['completed', 'failed', 'cancelled'] as const;
const count = ['count'] as const;
const error = [
  'network',
  'auth',
  'rate_limit',
  'provider',
  'validation',
  'permission',
  'timeout',
  'internal',
] as const;
const time = { kind: 'performance', buckets: TELEMETRY_TIME_BUCKETS } as const;

export const TELEMETRY_METRICS = {
  service_started: { kind: 'usage', buckets: count },
  service_stopped: { kind: 'usage', buckets: count },
  shell_started: { kind: 'usage', buckets: count },
  onboarding_completed: { kind: 'usage', buckets: count },
  panel_opened: {
    kind: 'usage',
    buckets: ['shortcut', 'status_item', 'mini_panel', 'onboarding', 'command', 'other'],
  },
  task_accepted: { kind: 'usage', buckets: ['new', 'follow_up'] },
  task_result: { kind: 'usage', buckets: result },
  activation: { kind: 'usage', buckets: ['opt_in', 'first_panel', 'first_task', 'first_success'] },
  active_day: {
    kind: 'usage',
    buckets: ['day_0', 'day_1', 'days_2_6', 'day_7', 'days_8_29', 'day_30', 'later'],
  },
  architecture: { kind: 'usage', buckets: ['arm64', 'x64'] },
  macos: { kind: 'usage', buckets: ['before_26', 'macos_26', 'later'] },
  settings_navigation: { kind: 'usage', buckets: ['section', 'search', 'issues'] },
  update_download: { kind: 'usage', buckets: ['completed', 'failed', 'interrupted'] },
  update_action: { kind: 'usage', buckets: ['check', 'install'] },

  service_memory: {
    kind: 'performance',
    buckets: ['under_128mb', '128_to_256mb', '256_to_512mb', '512mb_to_1gb', 'over_1gb'],
  },
  service_cpu: {
    kind: 'performance',
    buckets: ['under_1pct', '1_to_10pct', '10_to_50pct', 'over_50pct'],
  },
  task_duration: time,
  capture_ocr_duration: time,
  capture_freeze: time,
  queue_wait: time,
  run_preparation: time,
  inference_duration: time,
  first_output: time,
  first_text: time,
  tool_duration: time,
  compaction_duration: time,
  confirmation_wait: time,
  input_wait: time,
  provider_verify_duration: time,
  provider_login_duration: time,
  file_search_duration: time,
  capability_duration: time,
  computer_duration: time,
  preparation_result: {
    kind: 'performance',
    buckets: ['completed', 'error', 'stopped', 'no_turn'],
  },
  inference_result: {
    kind: 'performance',
    buckets: ['completed', 'error', 'aborted', 'interrupted'],
  },
  retry_result: { kind: 'performance', buckets: ['recovered', 'failed', 'cancelled'] },
  compaction_result: { kind: 'performance', buckets: [...result, 'skipped'] },
  compaction_reason: { kind: 'performance', buckets: ['manual', 'threshold', 'overflow'] },
  provider_verify: { kind: 'performance', buckets: ['completed', 'failed'] },
  provider_login: { kind: 'performance', buckets: [...result, 'timeout'] },
  task_failure: { kind: 'performance', buckets: error },

  automation_result: {
    kind: 'advanced',
    buckets: [...result, 'timeout', 'skipped', 'needs_attention'],
  },
  command_launch: { kind: 'advanced', buckets: ['task', 'dispatched', 'failed'] },
  command_result: { kind: 'advanced', buckets: result },
  memory_review: { kind: 'advanced', buckets: result },
  task_trigger: {
    kind: 'advanced',
    buckets: ['manual', 'command', 'shortcut', 'selection', 'automation', 'capture', 'plugin'],
  },
  tool_result: { kind: 'advanced', buckets: result },
  tool_family: {
    kind: 'advanced',
    buckets: [
      'files',
      'shell',
      'command',
      'automation',
      'web',
      'memory',
      'mcp',
      'plugin',
      'computer',
      'app',
      'view',
      'subagent',
      'skill',
      'other',
    ],
  },
  subagent_launch: { kind: 'advanced', buckets: ['completed', 'failed'] },
  confirmation_result: {
    kind: 'advanced',
    buckets: ['once', 'session', 'declined', 'cancelled', 'expired'],
  },
  input_result: { kind: 'advanced', buckets: ['answered', 'skipped', 'cancelled', 'expired'] },
  capability_result: {
    kind: 'advanced',
    buckets: ['completed', 'denied', 'unavailable', 'cancelled', 'timeout', 'failed'],
  },
  capability_caller: { kind: 'advanced', buckets: ['task', 'plugin', 'renderer'] },
  file_search: {
    kind: 'advanced',
    buckets: ['ok', 'partial', 'indexing', 'unavailable', 'superseded', 'failed'],
  },
  file_attach: { kind: 'advanced', buckets: ['completed', 'failed', 'gone'] },
  computer_operation: {
    kind: 'advanced',
    buckets: ['access', 'observe', 'act', 'sharing', 'other'],
  },
  computer_result: { kind: 'advanced', buckets: [...result, 'unconfirmed'] },
  computer_target: { kind: 'advanced', buckets: ['browser', 'native'] },
  plugin_install: { kind: 'advanced', buckets: ['catalog', 'custom', 'failed'] },
  plugin_remove: { kind: 'advanced', buckets: ['completed', 'failed'] },
  capture_session: {
    kind: 'advanced',
    buckets: ['screenshot', 'long_screenshot', 'recording', 'cancelled', 'denied', 'failed'],
  },
  recording: { kind: 'advanced', buckets: result },
  capture_ocr: { kind: 'advanced', buckets: ['completed', 'failed'] },
  selection_action: { kind: 'advanced', buckets: ['ask', 'command'] },
  native_approval: { kind: 'advanced', buckets: ['approved', 'denied'] },
  answer_action: { kind: 'advanced', buckets: ['copy', 'regenerate', 'fork'] },
  memory_proposal: { kind: 'advanced', buckets: ['accept', 'dismiss'] },
  view_open: { kind: 'advanced', buckets: ['opened'] },

  webcontent_exhausted: { kind: 'crash', buckets: count },
  webcontent_recovered: { kind: 'crash', buckets: count },
  native_crash: { kind: 'crash', buckets: ['app', 'driver'] },
  renderer_error: { kind: 'crash', buckets: ['render'] },
  service_error: { kind: 'crash', buckets: ['internal'] },
} as const satisfies Record<string, { kind: TelemetryKind; buckets: readonly string[] }>;

export type TelemetryMetric = keyof typeof TELEMETRY_METRICS;
export type TelemetryBucket<M extends TelemetryMetric> =
  (typeof TELEMETRY_METRICS)[M]['buckets'][number];
export type TelemetryDurationMetric = {
  [
    M in TelemetryMetric
  ]: (typeof TELEMETRY_METRICS)[M]['buckets'] extends typeof TELEMETRY_TIME_BUCKETS ? M : never;
}[TelemetryMetric];

// A feature-specific timing alone reveals that the feature was used.
export const TELEMETRY_ADVANCED_DURATIONS = [
  'tool_duration',
  'confirmation_wait',
  'input_wait',
  'file_search_duration',
  'capability_duration',
  'computer_duration',
  'capture_freeze',
  'capture_ocr_duration',
] as const satisfies readonly TelemetryDurationMetric[];

export function needsAdvancedConsent(metric: TelemetryMetric) {
  return TELEMETRY_ADVANCED_DURATIONS.some((m) => m === metric);
}

export const TELEMETRY_DAILY_LIMIT = 64;
interface TelemetryMeasurements {
  kind: TelemetryKind;
  metric: TelemetryMetric;
  counts: Record<string, number>;
}

/** Legacy receiver input. A v2 histogram cannot be retried idempotently. */
export interface TelemetryAggregate extends TelemetryMeasurements {
  schemaVersion: 2;
}

export interface TelemetrySubmission extends TelemetryMeasurements {
  schemaVersion: 3;
  /** One random UUID per histogram, reused only when retrying that histogram. */
  reportId: string;
}

export const TELEMETRY_REPORT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isTelemetryMetric(value: unknown): value is TelemetryMetric {
  return typeof value === 'string' && Object.hasOwn(TELEMETRY_METRICS, value);
}

export function validTelemetryCounts(
  metric: TelemetryMetric,
  counts: unknown,
): counts is Record<string, number> {
  if (typeof counts !== 'object' || !counts || Array.isArray(counts)) return false;
  const allowed: readonly string[] = TELEMETRY_METRICS[metric].buckets;
  let total = 0;
  for (const [bucket, value] of Object.entries(counts)) {
    if (
      !allowed.includes(bucket) ||
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 1
    )
      return false;
    total += value;
  }
  return total > 0 && total <= TELEMETRY_DAILY_LIMIT;
}

/** Validate actual contents, including the metric-specific dimension and total contribution. */
function validMeasurements(value: unknown): value is TelemetryMeasurements {
  return (
    typeof value === 'object' &&
    !!value &&
    !Array.isArray(value) &&
    Object.hasOwn(value, 'schemaVersion') &&
    Object.hasOwn(value, 'metric') &&
    Object.hasOwn(value, 'kind') &&
    Object.hasOwn(value, 'counts') &&
    'metric' in value &&
    isTelemetryMetric(value.metric) &&
    'kind' in value &&
    value.kind === TELEMETRY_METRICS[value.metric].kind &&
    'counts' in value &&
    validTelemetryCounts(value.metric, value.counts)
  );
}

export function isTelemetryAggregate(value: unknown): value is TelemetryAggregate {
  return (
    validMeasurements(value) &&
    Object.keys(value).length === 4 &&
    'schemaVersion' in value &&
    value.schemaVersion === 2
  );
}

export function isTelemetrySubmission(value: unknown): value is TelemetrySubmission {
  return (
    validMeasurements(value) &&
    Object.keys(value).length === 5 &&
    'schemaVersion' in value &&
    value.schemaVersion === 3 &&
    Object.hasOwn(value, 'reportId') &&
    'reportId' in value &&
    typeof value.reportId === 'string' &&
    TELEMETRY_REPORT_ID_PATTERN.test(value.reportId)
  );
}
