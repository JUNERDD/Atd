import {
  bucketTelemetryDurationMs,
  type AgentTask,
  type RunStatus,
  type TaskRun,
  type TelemetryErrorCategory,
  type TelemetryNonEmptyErrorCategory,
  type TelemetryTaskStatus,
  type TelemetryTriggerKind,
} from '@atd/agent-contracts';
import { AuthRequired } from '../credentials.js';
import { ConflictError, DrainingError, UpstreamError } from '../errors.js';
import { LedgerNotFound } from '../ledger.js';
import type { TelemetryService } from './service.js';

const EPHEMERAL_RUN_TRACK_LIMIT = 512;

interface RunTrackingState {
  shortcutRuns: Set<string>;
  runStartTimes: Map<string, number>;
}

const runTrackingByService = new WeakMap<TelemetryService, RunTrackingState>();

function trackingFor(telemetry: TelemetryService): RunTrackingState {
  let state = runTrackingByService.get(telemetry);
  if (!state) {
    state = { shortcutRuns: new Set(), runStartTimes: new Map() };
    runTrackingByService.set(telemetry, state);
  }
  return state;
}

/** Tracks a run launched from a command shortcut so `task.finished` records `shortcut`. */
export function noteShortcutRun(telemetry: TelemetryService | undefined, runId: string): void {
  if (!telemetry) return;
  const { shortcutRuns } = trackingFor(telemetry);
  shortcutRuns.add(runId);
  while (shortcutRuns.size > EPHEMERAL_RUN_TRACK_LIMIT) {
    const oldest = shortcutRuns.values().next().value;
    if (oldest === undefined) break;
    shortcutRuns.delete(oldest);
  }
}

/** Records the execution start timestamp for coarse duration bucketing on run completion. */
export function noteRunStarted(
  telemetry: TelemetryService | undefined,
  runId: string,
  nowMs = Date.now(),
): void {
  if (!telemetry) return;
  const { runStartTimes } = trackingFor(telemetry);
  runStartTimes.set(runId, nowMs);
  while (runStartTimes.size > EPHEMERAL_RUN_TRACK_LIMIT) {
    const oldest = runStartTimes.keys().next().value;
    if (oldest === undefined) break;
    runStartTimes.delete(oldest);
  }
}

function consumeRunMetadata(
  telemetry: TelemetryService,
  runId: string,
  fallbackCreatedAt: string,
  nowMs = Date.now(),
): { fromShortcut: boolean; durationMs: number } {
  const state = trackingFor(telemetry);
  const fromShortcut = state.shortcutRuns.delete(runId);
  const started = state.runStartTimes.get(runId);
  state.runStartTimes.delete(runId);
  if (started !== undefined) return { fromShortcut, durationMs: Math.max(0, nowMs - started) };
  const createdMs = Date.parse(fallbackCreatedAt);
  return {
    fromShortcut,
    durationMs: Number.isNaN(createdMs) ? 0 : Math.max(0, nowMs - createdMs),
  };
}

/** Coarse provenance of a run failure so telemetry classifies errors without reading user text. */
export interface RunFailureContext {
  kind: 'blocked' | 'inference' | 'auth' | 'unexpected';
  cause?: unknown;
}

const NETWORK_CODES = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

const TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'ABORT_ERR',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);
const PERMISSION_CODES = new Set(['EACCES', 'EPERM']);

function extractErrorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    const code = Reflect.get(current, 'code');
    if (typeof code === 'string' && code) return code;
    current = Reflect.get(current, 'cause');
  }
  return null;
}

function extractHttpStatus(error: unknown): number | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    const status = Reflect.get(current, 'status') ?? Reflect.get(current, 'statusCode');
    if (typeof status === 'number' && Number.isInteger(status)) return status;
    current = Reflect.get(current, 'cause');
  }
  return null;
}

function classifyByErrorText(text: string): TelemetryNonEmptyErrorCategory | null {
  if (!text.trim()) return null;
  if (
    /auth_required|unauthori[sz]ed|invalid.?api.?key|\b401\b|\b403\b|credential|keychain|keyring/i.test(
      text,
    )
  ) {
    return 'auth';
  }
  if (/\b429\b|rate.?limit|too many requests|quota/i.test(text)) return 'rate_limit';
  if (/timeout|timed.?out|etimedout/i.test(text)) return 'timeout';
  if (
    /enotfound|econnrefused|econnreset|ehostunreach|enetunreach|epipe|tls|cert|ssl|fetch failed|network/i.test(
      text,
    )
  ) {
    return 'network';
  }
  if (/permission|eacces|eperm|denied|forbidden|not allowed/i.test(text)) return 'permission';
  if (
    /invalid|validation|schema|malformed|\b400\b|\b413\b|\b422\b|context window|output limit/i.test(
      text,
    )
  ) {
    return 'validation';
  }
  return null;
}

/** Maps a settled run's origin and snapshot metadata to one of the 7 closed trigger kinds. */
export function resolveTaskTriggerKind(
  task: { origin?: AgentTask['origin'] | undefined },
  run: Pick<TaskRun, 'snapshot'>,
  fromShortcut: boolean,
): TelemetryTriggerKind {
  if (run.snapshot.trigger !== undefined || task.origin?.kind === 'automation') return 'automation';
  if (task.origin?.kind === 'plugin' || task.origin?.kind === 'app') return 'plugin';
  if (fromShortcut) return 'shortcut';
  if (
    run.snapshot.fromCapture === true ||
    run.snapshot.captureOutput !== undefined ||
    run.snapshot.input.source === 'screenshot' ||
    run.snapshot.input.source === 'recording'
  ) {
    return 'capture';
  }
  if (run.snapshot.input.source === 'selection') return 'selection';
  if (run.snapshot.fromCommand === true) return 'command';
  return 'manual';
}

/** Classifies a run failure into a closed error category without reading user prompts or messages. */
export function classifyTaskErrorCategory(
  errorText: string,
  failure?: RunFailureContext,
): TelemetryNonEmptyErrorCategory {
  if (failure?.kind === 'blocked') return 'validation';
  if (failure?.kind === 'auth') return 'auth';

  const cause = failure?.cause;
  if (cause instanceof AuthRequired) return 'auth';
  if (cause instanceof UpstreamError) return 'provider';
  if (cause instanceof ConflictError || cause instanceof LedgerNotFound) return 'validation';
  if (cause instanceof DrainingError) return 'internal';

  const code = extractErrorCode(cause);
  if (code) {
    if (NETWORK_CODES.has(code)) return 'network';
    if (TIMEOUT_CODES.has(code)) return 'timeout';
    if (PERMISSION_CODES.has(code)) return 'permission';
  }

  const status = extractHttpStatus(cause);
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 400 || status === 413 || status === 422) return 'validation';
  if (status !== null && status >= 500) return 'provider';

  if (cause instanceof Error && cause.name === 'TimeoutError') return 'timeout';

  const fromText = classifyByErrorText(errorText);
  if (fromText) return fromText;

  if (failure?.kind === 'inference') return 'provider';
  return 'internal';
}

function toTelemetryTaskStatus(status: RunStatus): TelemetryTaskStatus | null {
  switch (status) {
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'stopped':
    case 'cancelled':
    case 'interrupted':
      return 'cancelled';
    case 'queued':
    case 'running':
    case 'awaiting_input':
    case 'awaiting_confirmation':
    case 'stopping':
    case 'unknown':
      return null;
  }
}

/** Emits coarse `task.finished` usage telemetry and `error.captured` for unexpected service failures. */
export function recordTaskRunTelemetry(
  telemetry: TelemetryService | undefined,
  task: { origin?: AgentTask['origin'] | undefined },
  run: Pick<TaskRun, 'id' | 'createdAt' | 'snapshot'>,
  status: RunStatus,
  errorText: string,
  failure?: RunFailureContext,
): void {
  if (!telemetry) return;
  const telemetryStatus = toTelemetryTaskStatus(status);
  const { fromShortcut, durationMs } = consumeRunMetadata(telemetry, run.id, run.createdAt);
  if (!telemetryStatus) return;

  const errorCategory: TelemetryErrorCategory =
    telemetryStatus === 'failed' ? classifyTaskErrorCategory(errorText, failure) : 'none';

  void telemetry.recordTaskFinished({
    triggerKind: resolveTaskTriggerKind(task, run, fromShortcut),
    status: telemetryStatus,
    errorCategory,
    durationBucket: bucketTelemetryDurationMs(durationMs),
  });

  if (
    telemetryStatus === 'failed' &&
    failure?.kind === 'unexpected' &&
    (errorCategory === 'internal' || errorCategory === 'crash')
  ) {
    void telemetry.recordErrorCaptured('service', errorCategory);
  }
}

/** Emits `error.captured` when an unexpected exception escapes run orchestration outside `TaskRunner`. */
export function recordUnexpectedServiceError(
  telemetry: TelemetryService | undefined,
  error: unknown,
): void {
  if (!telemetry) return;
  const category = classifyTaskErrorCategory(error instanceof Error ? error.message : '', {
    kind: 'unexpected',
    cause: error,
  });
  if (category === 'internal' || category === 'crash') {
    void telemetry.recordErrorCaptured('service', category);
  }
}
