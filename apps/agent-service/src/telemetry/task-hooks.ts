import {
  type AgentTask,
  type RunStatus,
  type TaskRun,
  TELEMETRY_KINDS,
  type TelemetryKind,
  type TelemetryNonEmptyErrorCategory,
  type TelemetryTaskStatus,
  type TelemetryTriggerKind,
} from '@atd/agent-contracts';
import { AuthRequired } from '../credentials.js';
import { ConflictError, DrainingError, UpstreamError } from '../errors.js';
import { LedgerNotFound } from '../ledger.js';
import type { TelemetryService } from './service.js';
import type { TelemetryObservation } from './observation.js';

interface RunTrackingState {
  fromShortcut: boolean;
  followUp: boolean;
  started?: number;
  observation: TelemetryObservation;
}

const runs = new WeakMap<TelemetryService, Map<string, RunTrackingState>>();

export function noteRunAccepted(
  telemetry: TelemetryService | undefined,
  observation: TelemetryObservation | undefined,
  runId: string,
  fromShortcut: boolean,
  followUp: boolean,
) {
  if (!telemetry || !observation) return;
  if (!TELEMETRY_KINDS.some((kind) => observation.active(kind))) return;
  observation.observe('task_accepted', followUp ? 'follow_up' : 'new');
  const tracked = runs.get(telemetry) ?? new Map<string, RunTrackingState>();
  tracked.set(runId, {
    observation,
    followUp: observation.active('advanced') && followUp,
    fromShortcut: observation.active('advanced') && fromShortcut,
  });
  runs.set(telemetry, tracked);
  if (tracked.size > 512) {
    const first = tracked.keys().next().value;
    if (first !== undefined) tracked.delete(first);
  }
}

export function forgetRunTracking(telemetry: TelemetryService, kind: TelemetryKind) {
  const tracked = runs.get(telemetry);
  if (!tracked) return;
  for (const [id, state] of tracked) {
    if (kind === 'advanced') {
      state.fromShortcut = false;
      state.followUp = false;
    }
    if (kind === 'performance') delete state.started;
    const { observation } = state;
    if (!TELEMETRY_KINDS.some((kind) => observation.active(kind))) tracked.delete(id);
  }
}

export function runObservation(telemetry: TelemetryService | undefined, runId: string) {
  return telemetry && runs.get(telemetry)?.get(runId)?.observation;
}

/** Do not reset on continuation after a confirmation or an input request. */
export function noteRunStarted(telemetry: TelemetryService | undefined, runId: string) {
  const state = telemetry && runs.get(telemetry)?.get(runId);
  if (state?.observation.active('performance')) state.started ??= performance.now();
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

export function recordTaskRunTelemetry(
  telemetry: TelemetryService | undefined,
  task: { origin?: AgentTask['origin'] | undefined },
  run: Pick<TaskRun, 'id' | 'createdAt' | 'snapshot'>,
  status: RunStatus,
  errorText: string,
  failure?: RunFailureContext,
): void {
  if (!telemetry) return;
  const state = runs.get(telemetry)?.get(run.id);
  if (!state) return;
  runs.get(telemetry)?.delete(run.id);
  const result = toTelemetryTaskStatus(status);
  if (!result) return;
  const { observation, started, fromShortcut } = state;
  observation.observe('task_result', result);
  if (observation.active('advanced')) {
    if (run.snapshot.fromCommand === true) observation.observe('command_result', result);
    observation.observe(
      'task_trigger',
      resolveTaskTriggerKind(state.followUp ? {} : task, run, fromShortcut),
    );
  }
  if (started !== undefined) observation.duration('task_duration', performance.now() - started);
  if (result !== 'failed' || (!observation.active('performance') && !observation.active('crash')))
    return;
  const category = classifyTaskErrorCategory(errorText, failure);
  observation.observe('task_failure', category);
  if (failure?.kind === 'unexpected' && category === 'internal')
    observation.observe('service_error', category);
}

export function recordUnexpectedServiceError(
  telemetry: TelemetryService | undefined,
  runId: string,
  error: unknown,
): void {
  const observation = runObservation(telemetry, runId);
  if (!observation?.active('crash')) return;
  const category = classifyTaskErrorCategory(error instanceof Error ? error.message : '', {
    kind: 'unexpected',
    cause: error,
  });
  if (category === 'internal') observation.observe('service_error', category);
}
