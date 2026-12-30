import { Type, type Static } from 'typebox';
import { TELEMETRY_METRICS, type TelemetryBucket } from './telemetry-metrics.js';
export * from './telemetry-metrics.js';

export const DEFAULT_TELEMETRY_ENDPOINT = 'https://telemetry.atd.best/v1/events';
export const TELEMETRY_SPOOL_MAX_BYTES = 262_144;
export const TELEMETRY_SPOOL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export type TelemetryNonEmptyErrorCategory = TelemetryBucket<'task_failure'>;
export type TelemetryTriggerKind = TelemetryBucket<'task_trigger'>;
export type TelemetryTaskStatus = TelemetryBucket<'task_result'>;
export const TELEMETRY_PANEL_ENTRIES = TELEMETRY_METRICS.panel_opened.buckets;
export const TelemetryPanelEntrySchema = Type.Enum(TELEMETRY_PANEL_ENTRIES);
export type TelemetryPanelEntry = TelemetryBucket<'panel_opened'>;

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
