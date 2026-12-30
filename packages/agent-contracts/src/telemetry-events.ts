import { Type, type Static } from 'typebox';
import {
  TELEMETRY_MAX_BATCH_EVENTS,
  TelemetryArchSchema,
  TelemetryCodeTokenSchema,
  TelemetryCrashFrameSchema,
  TelemetryCrashProcessSchema,
  TelemetryDailyTokenSchema,
  TelemetryDisabledReasonSchema,
  TelemetryDurationBucketSchema,
  TelemetryErrorCategorySchema,
  TelemetryEventIdSchema,
  TelemetryNonEmptyErrorCategorySchema,
  TelemetryPanelEntrySchema,
  TelemetryPluginSourceSchema,
  TelemetryReportIdSchema,
  TelemetrySurfaceSchema,
  TelemetryTaskStatusSchema,
  TelemetryTimestampSchema,
  TelemetryTriggerKindSchema,
  TelemetryVersionStringSchema,
} from './telemetry.js';
import { AppLanguageSchema } from './workspace.js';

/**
 * Closed telemetry record, batch export, renderer/shell intake, and status inspection contracts.
 * Every object schema disables `additionalProperties` so unapproved fields fail validation.
 */

const EmptyPropertiesSchema = Type.Object({}, { additionalProperties: false });

const recordBaseFields = {
  schemaVersion: Type.Literal(1),
  id: TelemetryEventIdSchema,
  timestamp: TelemetryTimestampSchema,
  appVersion: TelemetryVersionStringSchema,
  buildVersion: TelemetryVersionStringSchema,
  osVersion: TelemetryVersionStringSchema,
  arch: TelemetryArchSchema,
  language: AppLanguageSchema,
};

const usageRecordBaseFields = {
  ...recordBaseFields,
  kind: Type.Literal('usage'),
  dailyToken: Type.Optional(TelemetryDailyTokenSchema),
};

const crashRecordBaseFields = {
  ...recordBaseFields,
  kind: Type.Literal('crash'),
};

const shellHostFields = {
  arch: TelemetryArchSchema,
  appVersion: TelemetryVersionStringSchema,
  buildVersion: TelemetryVersionStringSchema,
  osVersion: TelemetryVersionStringSchema,
};

const ipsSummaryFields = {
  reportId: TelemetryReportIdSchema,
  processName: TelemetryCrashProcessSchema,
  exceptionType: Type.Optional(TelemetryCodeTokenSchema),
  signal: Type.Optional(TelemetryCodeTokenSchema),
  terminationNamespace: Type.Optional(TelemetryCodeTokenSchema),
  terminationCode: Type.Optional(
    Type.Integer({ minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }),
  ),
  frames: Type.Array(TelemetryCrashFrameSchema, { maxItems: 32 }),
};

/** Closed union of all 9 persisted/exported telemetry event records. */
export const TelemetryRecordSchema = Type.Union([
  Type.Object(
    {
      ...usageRecordBaseFields,
      event: Type.Literal('app.session_started'),
      properties: EmptyPropertiesSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...usageRecordBaseFields,
      event: Type.Literal('shell.started'),
      properties: EmptyPropertiesSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...usageRecordBaseFields,
      event: Type.Literal('onboarding.completed'),
      properties: EmptyPropertiesSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...usageRecordBaseFields,
      event: Type.Literal('panel.opened'),
      properties: Type.Object(
        { entry: TelemetryPanelEntrySchema },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...usageRecordBaseFields,
      event: Type.Literal('task.finished'),
      properties: Type.Object(
        {
          triggerKind: TelemetryTriggerKindSchema,
          status: TelemetryTaskStatusSchema,
          errorCategory: TelemetryErrorCategorySchema,
          durationBucket: TelemetryDurationBucketSchema,
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...usageRecordBaseFields,
      event: Type.Literal('plugin.installed'),
      properties: Type.Object(
        { source: TelemetryPluginSourceSchema },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...crashRecordBaseFields,
      event: Type.Literal('error.captured'),
      properties: Type.Object(
        {
          surface: TelemetrySurfaceSchema,
          errorCategory: TelemetryNonEmptyErrorCategorySchema,
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...crashRecordBaseFields,
      event: Type.Literal('shell.webcontent_recovered'),
      properties: EmptyPropertiesSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...crashRecordBaseFields,
      event: Type.Literal('crash.ips_summary'),
      properties: Type.Object(ipsSummaryFields, { additionalProperties: false }),
    },
    { additionalProperties: false },
  ),
]);
export type TelemetryRecord = Static<typeof TelemetryRecordSchema>;

/** Outbound batch payload posted by the service to the telemetry ingest endpoint. */
export const TelemetryExportBatchSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    sentAt: TelemetryTimestampSchema,
    events: Type.Array(TelemetryRecordSchema, {
      minItems: 1,
      maxItems: TELEMETRY_MAX_BATCH_EVENTS,
    }),
  },
  { additionalProperties: false },
);
export type TelemetryExportBatch = Static<typeof TelemetryExportBatchSchema>;

/** Request body for `POST /v1/telemetry/events` from the renderer. */
export const RendererTelemetryEventRequestSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal('usage'),
      event: Type.Literal('onboarding.completed'),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('usage'),
      event: Type.Literal('panel.opened'),
      entry: TelemetryPanelEntrySchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('usage'),
      event: Type.Literal('plugin.installed'),
      source: TelemetryPluginSourceSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('crash'),
      event: Type.Literal('error.captured'),
      surface: Type.Literal('renderer'),
      errorCategory: TelemetryNonEmptyErrorCategorySchema,
    },
    { additionalProperties: false },
  ),
]);
export type RendererTelemetryEventRequest = Static<typeof RendererTelemetryEventRequestSchema>;

/** Response body for `POST /v1/telemetry/events`. */
export const TelemetryEventAckSchema = Type.Object(
  { accepted: Type.Boolean() },
  { additionalProperties: false },
);
export type TelemetryEventAck = Static<typeof TelemetryEventAckSchema>;

/** Closed union of native macOS shell telemetry events sent to `/v1/admin/telemetry/events`. */
export const ShellTelemetryEventSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal('usage'),
      event: Type.Literal('shell.started'),
      ...shellHostFields,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('crash'),
      event: Type.Literal('shell.webcontent_recovered'),
      ...shellHostFields,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('crash'),
      event: Type.Literal('crash.ips_summary'),
      ...shellHostFields,
      ...ipsSummaryFields,
    },
    { additionalProperties: false },
  ),
]);
export type ShellTelemetryEvent = Static<typeof ShellTelemetryEventSchema>;

/** Request body for `POST /v1/admin/telemetry/events` from the native macOS shell. */
export const ShellTelemetryBatchRequestSchema = Type.Object(
  {
    events: Type.Array(ShellTelemetryEventSchema, { minItems: 1, maxItems: 20 }),
  },
  { additionalProperties: false },
);
export type ShellTelemetryBatchRequest = Static<typeof ShellTelemetryBatchRequestSchema>;

/** Response body for `POST /v1/admin/telemetry/events`. */
export const ShellTelemetryBatchResponseSchema = Type.Object(
  { accepted: Type.Integer({ minimum: 0 }) },
  { additionalProperties: false },
);
export type ShellTelemetryBatchResponse = Static<typeof ShellTelemetryBatchResponseSchema>;

/** Response body for `GET /v1/telemetry/status`, shown in Settings for user inspection. */
export const TelemetryStatusResponseSchema = Type.Object(
  {
    usageEnabled: Type.Boolean(),
    crashEnabled: Type.Boolean(),
    effectiveUsageActive: Type.Boolean(),
    effectiveCrashActive: Type.Boolean(),
    debugLocalOnly: Type.Boolean(),
    effectiveDisabledReason: Type.Union([TelemetryDisabledReasonSchema, Type.Null()]),
    endpointHost: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
    allowedFields: Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { maxItems: 32 }),
    recentSamples: Type.Array(TelemetryRecordSchema, { maxItems: 20 }),
  },
  { additionalProperties: false },
);
export type TelemetryStatusResponse = Static<typeof TelemetryStatusResponseSchema>;
