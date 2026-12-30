import { Type, type Static } from 'typebox';
import {
  TELEMETRY_METRICS,
  TELEMETRY_KINDS,
  TELEMETRY_DAILY_LIMIT,
  isTelemetryMetric,
  type TelemetryMetric,
  type TelemetryBucket,
  TelemetryPanelEntrySchema,
  TelemetryDisabledReasonSchema,
} from './telemetry.js';

const closed = { additionalProperties: false } as const;
const clock = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const since = Type.Union([clock, Type.Null()]);
function buckets<const M extends TelemetryMetric>(event: M) {
  const values: readonly TelemetryBucket<M>[] = TELEMETRY_METRICS[event].buckets;
  return Type.Enum(values);
}

function renderer<const M extends TelemetryMetric>(event: M) {
  return Type.Object(
    {
      kind: Type.Literal<(typeof TELEMETRY_METRICS)[M]['kind']>(TELEMETRY_METRICS[event].kind),
      event: Type.Literal(event),
      bucket: buckets(event),
    },
    closed,
  );
}
export const RendererTelemetryEventRequestSchema = Type.Union([
  Type.Object({ kind: Type.Literal('usage'), event: Type.Literal('onboarding.completed') }, closed),
  Type.Object(
    {
      kind: Type.Literal('usage'),
      event: Type.Literal('panel.opened'),
      entry: TelemetryPanelEntrySchema,
    },
    closed,
  ),
  Type.Object(
    {
      kind: Type.Literal('crash'),
      event: Type.Literal('error.captured'),
      surface: Type.Literal('renderer'),
      errorCategory: buckets('renderer_error'),
    },
    closed,
  ),
  renderer('settings_navigation'),
  renderer('memory_proposal'),
  renderer('answer_action'),
  renderer('view_open'),
]);
export type RendererTelemetryEventRequest = Static<typeof RendererTelemetryEventRequestSchema>;
/** Local event time rejects delayed relay messages crossing the consent boundary. */
export const RendererTelemetryEnvelopeSchema = Type.Object(
  {
    occurredAtMs: clock,
    event: RendererTelemetryEventRequestSchema,
  },
  closed,
);
export type RendererTelemetryEnvelope = Static<typeof RendererTelemetryEnvelopeSchema>;
export const TelemetryEventAckSchema = Type.Object({ accepted: Type.Boolean() }, closed);
export type TelemetryEventAck = Static<typeof TelemetryEventAckSchema>;

function shell<const M extends TelemetryMetric>(event: M) {
  return Type.Object(
    { event: Type.Literal(event), bucket: buckets(event), sinceMs: clock },
    closed,
  );
}
function captureTiming<const M extends 'capture_ocr_duration' | 'capture_freeze'>(event: M) {
  return Type.Object(
    { event: Type.Literal(event), bucket: buckets(event), sinceMs: clock, advancedSinceMs: clock },
    closed,
  );
}
export const ShellTelemetryEventSchema = Type.Union([
  shell('shell_started'),
  shell('update_action'),
  shell('update_download'),
  shell('capture_session'),
  shell('recording'),
  shell('capture_ocr'),
  captureTiming('capture_ocr_duration'),
  captureTiming('capture_freeze'),
  shell('selection_action'),
  shell('native_approval'),
  shell('webcontent_recovered'),
  shell('webcontent_exhausted'),
  shell('native_crash'),
]);
export type ShellTelemetryEvent = Static<typeof ShellTelemetryEventSchema>;
export const ShellTelemetryBatchRequestSchema = Type.Object(
  {
    events: Type.Array(ShellTelemetryEventSchema, { minItems: 1, maxItems: 20 }),
  },
  closed,
);
export type ShellTelemetryBatchRequest = Static<typeof ShellTelemetryBatchRequestSchema>;
export const ShellTelemetryBatchResponseSchema = Type.Object(
  { accepted: Type.Integer({ minimum: 0, maximum: 20 }) },
  closed,
);
export type ShellTelemetryBatchResponse = Static<typeof ShellTelemetryBatchResponseSchema>;

/** Local preview includes the aggregation day but never exposes the queue's retry ID. */
export const TelemetryRecordSchema = Type.Object(
  {
    day: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
    kind: Type.Enum(TELEMETRY_KINDS),
    metric: Type.Enum(Object.keys(TELEMETRY_METRICS).filter(isTelemetryMetric)),
    counts: Type.Record(
      Type.String({ pattern: '^[a-z0-9_]{1,40}$' }),
      Type.Integer({ minimum: 1, maximum: TELEMETRY_DAILY_LIMIT }),
      { ...closed, minProperties: 1, maxProperties: 24 },
    ),
  },
  closed,
);
export type TelemetryRecord = Static<typeof TelemetryRecordSchema>;
export const TELEMETRY_MAX_SUMMARIES = Object.keys(TELEMETRY_METRICS).length * 7;
export const TelemetryStatusResponseSchema = Type.Object(
  {
    usageEnabled: Type.Boolean(),
    performanceEnabled: Type.Boolean(),
    advancedEnabled: Type.Boolean(),
    crashEnabled: Type.Boolean(),
    effectiveUsageActive: Type.Boolean(),
    effectivePerformanceActive: Type.Boolean(),
    effectiveAdvancedActive: Type.Boolean(),
    effectiveCrashActive: Type.Boolean(),
    usageSinceMs: since,
    performanceSinceMs: since,
    advancedSinceMs: since,
    crashSinceMs: since,
    debugLocalOnly: Type.Boolean(),
    effectiveDisabledReason: Type.Union([TelemetryDisabledReasonSchema, Type.Null()]),
    endpointHost: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
    allowedFields: Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { maxItems: 128 }),
    recentSamples: Type.Array(TelemetryRecordSchema, { maxItems: TELEMETRY_MAX_SUMMARIES }),
  },
  closed,
);
export type TelemetryStatusResponse = Static<typeof TelemetryStatusResponseSchema>;
