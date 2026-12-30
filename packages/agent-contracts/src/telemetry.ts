import { Type, type Static } from 'typebox';

/**
 * Closed primitive schemas and limits for opt-in telemetry. Every value space is bounded and
 * free-form maps are excluded so payloads cannot carry prompts, paths, or user identifiers.
 */

export const DEFAULT_TELEMETRY_ENDPOINT = 'https://telemetry.atd.best/v1/events';
export const TELEMETRY_MAX_BATCH_EVENTS = 50;
export const TELEMETRY_MAX_BATCH_BYTES = 32_768;
export const TELEMETRY_SPOOL_MAX_BYTES = 262_144;
export const TELEMETRY_SPOOL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const TELEMETRY_DAILY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export const TELEMETRY_KINDS = ['usage', 'crash'] as const;
export const TelemetryKindSchema = Type.Union([Type.Literal('usage'), Type.Literal('crash')]);
export type TelemetryKind = Static<typeof TelemetryKindSchema>;

export const TELEMETRY_ARCHES = ['arm64', 'x64'] as const;
export const TelemetryArchSchema = Type.Union([Type.Literal('arm64'), Type.Literal('x64')]);
export type TelemetryArch = Static<typeof TelemetryArchSchema>;

export const TELEMETRY_DISABLED_REASONS = [
  'env_do_not_track',
  'env_telemetry_disabled',
  'env_offline',
  'development_mode',
  'unconfigured_endpoint',
] as const;
export const TelemetryDisabledReasonSchema = Type.Union([
  Type.Literal('env_do_not_track'),
  Type.Literal('env_telemetry_disabled'),
  Type.Literal('env_offline'),
  Type.Literal('development_mode'),
  Type.Literal('unconfigured_endpoint'),
]);
export type TelemetryDisabledReason = Static<typeof TelemetryDisabledReasonSchema>;

export const TELEMETRY_DURATION_BUCKETS = [
  'under_1s',
  '1s_to_5s',
  '5s_to_30s',
  '30s_to_2m',
  'over_2m',
] as const;
export const TelemetryDurationBucketSchema = Type.Union([
  Type.Literal('under_1s'),
  Type.Literal('1s_to_5s'),
  Type.Literal('5s_to_30s'),
  Type.Literal('30s_to_2m'),
  Type.Literal('over_2m'),
]);
export type TelemetryDurationBucket = Static<typeof TelemetryDurationBucketSchema>;

/** Coarsens a raw elapsed duration in milliseconds into one of the five closed telemetry buckets. */
export function bucketTelemetryDurationMs(durationMs: number): TelemetryDurationBucket {
  if (!Number.isFinite(durationMs)) {
    return durationMs === Number.POSITIVE_INFINITY ? 'over_2m' : 'under_1s';
  }
  if (durationMs < 1_000) return 'under_1s';
  if (durationMs < 5_000) return '1s_to_5s';
  if (durationMs < 30_000) return '5s_to_30s';
  if (durationMs < 120_000) return '30s_to_2m';
  return 'over_2m';
}

export const TELEMETRY_TASK_STATUSES = ['completed', 'failed', 'cancelled'] as const;
export const TelemetryTaskStatusSchema = Type.Union([
  Type.Literal('completed'),
  Type.Literal('failed'),
  Type.Literal('cancelled'),
]);
export type TelemetryTaskStatus = Static<typeof TelemetryTaskStatusSchema>;

export const TELEMETRY_TRIGGER_KINDS = [
  'manual',
  'command',
  'shortcut',
  'selection',
  'automation',
  'capture',
  'plugin',
] as const;
export const TelemetryTriggerKindSchema = Type.Union([
  Type.Literal('manual'),
  Type.Literal('command'),
  Type.Literal('shortcut'),
  Type.Literal('selection'),
  Type.Literal('automation'),
  Type.Literal('capture'),
  Type.Literal('plugin'),
]);
export type TelemetryTriggerKind = Static<typeof TelemetryTriggerKindSchema>;

export const TELEMETRY_NON_EMPTY_ERROR_CATEGORIES = [
  'network',
  'auth',
  'rate_limit',
  'provider',
  'validation',
  'permission',
  'timeout',
  'crash',
  'render',
  'internal',
] as const;
export const TelemetryNonEmptyErrorCategorySchema = Type.Union([
  Type.Literal('network'),
  Type.Literal('auth'),
  Type.Literal('rate_limit'),
  Type.Literal('provider'),
  Type.Literal('validation'),
  Type.Literal('permission'),
  Type.Literal('timeout'),
  Type.Literal('crash'),
  Type.Literal('render'),
  Type.Literal('internal'),
]);
export type TelemetryNonEmptyErrorCategory = Static<typeof TelemetryNonEmptyErrorCategorySchema>;

export const TELEMETRY_ERROR_CATEGORIES = [
  'none',
  ...TELEMETRY_NON_EMPTY_ERROR_CATEGORIES,
] as const;
export const TelemetryErrorCategorySchema = Type.Union([
  Type.Literal('none'),
  TelemetryNonEmptyErrorCategorySchema,
]);
export type TelemetryErrorCategory = Static<typeof TelemetryErrorCategorySchema>;

export const TELEMETRY_PLUGIN_SOURCES = ['catalog', 'custom'] as const;
export const TelemetryPluginSourceSchema = Type.Union([
  Type.Literal('catalog'),
  Type.Literal('custom'),
]);
export type TelemetryPluginSource = Static<typeof TelemetryPluginSourceSchema>;

export const TELEMETRY_PANEL_ENTRIES = [
  'shortcut',
  'status_item',
  'mini_panel',
  'onboarding',
  'command',
  'other',
] as const;
export const TelemetryPanelEntrySchema = Type.Union([
  Type.Literal('shortcut'),
  Type.Literal('status_item'),
  Type.Literal('mini_panel'),
  Type.Literal('onboarding'),
  Type.Literal('command'),
  Type.Literal('other'),
]);
export type TelemetryPanelEntry = Static<typeof TelemetryPanelEntrySchema>;

export const TELEMETRY_SURFACES = ['renderer', 'service', 'shell'] as const;
export const TelemetrySurfaceSchema = Type.Union([
  Type.Literal('renderer'),
  Type.Literal('service'),
  Type.Literal('shell'),
]);
export type TelemetrySurface = Static<typeof TelemetrySurfaceSchema>;

export const TELEMETRY_CRASH_PROCESSES = ['Atd', 'atd-computer-driver'] as const;
export const TelemetryCrashProcessSchema = Type.Union([
  Type.Literal('Atd'),
  Type.Literal('atd-computer-driver'),
]);
export type TelemetryCrashProcess = Static<typeof TelemetryCrashProcessSchema>;

export const TELEMETRY_ALLOWED_IMAGES = [
  'Atd',
  'atd-computer-driver',
  'AICore',
  'AIRelay',
  'AIShell',
  'AIComputerDriver',
  'AIWidgetModel',
  'AIWidgetRender',
] as const;
export const TelemetryAllowedImageSchema = Type.Union([
  Type.Literal('Atd'),
  Type.Literal('atd-computer-driver'),
  Type.Literal('AICore'),
  Type.Literal('AIRelay'),
  Type.Literal('AIShell'),
  Type.Literal('AIComputerDriver'),
  Type.Literal('AIWidgetModel'),
  Type.Literal('AIWidgetRender'),
]);
export type TelemetryAllowedImage = Static<typeof TelemetryAllowedImageSchema>;

export const TelemetryVersionStringSchema = Type.String({
  minLength: 1,
  maxLength: 32,
  pattern: '^[0-9A-Za-z._+-]{1,32}$',
});

export const TelemetryCodeTokenSchema = Type.String({
  minLength: 1,
  maxLength: 48,
  pattern: '^[0-9A-Za-z._:-]{1,48}$',
});

export const TelemetryDailyTokenSchema = Type.String({
  minLength: 32,
  maxLength: 32,
  pattern: '^[0-9a-f]{32}$',
});

export const TelemetryReportIdSchema = Type.String({
  minLength: 16,
  maxLength: 64,
  pattern: '^[0-9a-f]{16,64}$',
});

export const TelemetryImageUuidSchema = Type.String({
  minLength: 32,
  maxLength: 36,
  pattern: '^[0-9A-Fa-f-]{32,36}$',
});

export const TelemetryEventIdSchema = Type.String({
  minLength: 16,
  maxLength: 64,
  pattern: '^[0-9A-Za-z_-]{16,64}$',
});

export const TelemetryTimestampSchema = Type.String({
  minLength: 20,
  maxLength: 32,
  pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{3})?Z$',
});

/** One symbol-free stack frame from an allowed Atd binary image. */
export const TelemetryCrashFrameSchema = Type.Object(
  {
    frameIndex: Type.Integer({ minimum: 0, maximum: 63 }),
    imageName: TelemetryAllowedImageSchema,
    imageUuid: TelemetryImageUuidSchema,
    imageOffset: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
  },
  { additionalProperties: false },
);
export type TelemetryCrashFrame = Static<typeof TelemetryCrashFrameSchema>;
