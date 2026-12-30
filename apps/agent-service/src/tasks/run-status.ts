import {
  ANSWER_PREVIEW_CHARS,
  errorMessage,
  isTerminalStatus,
  rootExecutionId,
  type RunStatus,
  type RunStatusData,
  type TaskRun,
} from '@atd/agent-contracts';
import { finalAnswer } from '../automations/outcome.js';
import { AuthRequired } from '../credentials.js';
import type { LiveState } from '../live-state.js';
import { inferenceError } from '../providers/inference-result.js';
import type { RunnerContext } from '../task-runner.js';
import { lastAssistant } from '../task-view.js';
import {
  noteRunStarted,
  recordTaskRunTelemetry,
  type RunFailureContext,
} from '../telemetry/index.js';
import { createClamp } from '../transcript-details/clamp.js';

/** Settled statuses whose result waits for the person to see it (`TaskRun.unread`). */
const UNREAD: ReadonlySet<RunStatus> = new Set(['completed', 'failed', 'interrupted', 'unknown']);

/** One status change of a root run; `answer` is its final answer when it completed. */
export interface RunStatusChange {
  runId: string;
  status: RunStatus;
  error?: string;
  answer?: string;
  failure?: RunFailureContext | undefined;
}

/**
 * Saves a root run's status, bumping the task's `updatedAt`, and announces it as a `run.status`
 * event. A settled run never changes again, and a stopping one only settles: cleanup from a
 * cancelled tool must not revive its run. What a settled run leaves to see is saved in the same
 * write and travels in the same event, so a client never shows the run settled without it: its
 * suggestions marker (`NextStepJobs.markPending`) and its result (`markSettledResult`).
 */
export async function writeRunStatus(
  ctx: Pick<RunnerContext, 'ledger' | 'events' | 'nextSteps' | 'telemetry'>,
  taskId: string,
  change: RunStatusChange,
): Promise<void> {
  const { runId, status } = change;
  const error = change.error ?? '';
  if (status === 'running') noteRunStarted(ctx.telemetry, runId);
  const settled = await ctx.ledger.change((data) => {
    const task = data.tasks.find((item) => item.id === taskId);
    const run = task?.runs.find((item) => item.id === runId);
    if (!task || !run || isTerminalStatus(run.status)) return null;
    if (run.status === 'stopping' && !isTerminalStatus(status)) return null;
    run.status = status;
    run.error = error;
    task.updatedAt = new Date().toISOString();
    if (status === 'completed') ctx.nextSteps.markPending(task, run);
    markSettledResult(run, change.answer ?? '');
    return {
      resultData: settledResultData(run),
      origin: task.origin,
      runMeta: { id: run.id, createdAt: run.createdAt, snapshot: run.snapshot },
    };
  });
  if (!settled) return;
  ctx.events.publish({
    taskId,
    runId,
    executionId: rootExecutionId(runId),
    type: 'run.status',
    data: { status, error, ...ctx.nextSteps.statusData(taskId, runId), ...settled.resultData },
  });
  if (isTerminalStatus(status)) {
    recordTaskRunTelemetry(
      ctx.telemetry,
      { origin: settled.origin },
      settled.runMeta,
      status,
      error,
      change.failure,
    );
  }
}

/** Settles a finished prompt turn into `stopped`, `failed` (inference), or `completed`. */
export async function settlePromptResult(options: {
  runId: string;
  live: LiveState;
  isStopping: () => boolean;
  beforeCompleted: () => Promise<void>;
  setStatus: (change: RunStatusChange) => Promise<void>;
}): Promise<void> {
  const { runId, live, isStopping, beforeCompleted, setStatus } = options;
  const last = lastAssistant(live.manager.getBranch());
  const error = last ? (inferenceError(last) ?? '') : '';
  if (!error && !isStopping()) await beforeCompleted();
  if (isStopping()) await setStatus({ runId, status: 'stopped' });
  else if (error)
    await setStatus({ runId, status: 'failed', error, failure: { kind: 'inference' } });
  else {
    const answer = finalAnswer(live.transcript.snapshot().blocks, runId);
    await setStatus({ runId, status: 'completed', answer });
  }
}

/** Settles an exception thrown during run execution into its terminal ledger status and telemetry. */
export async function settleRunError(
  ctx: Pick<RunnerContext, 'ledger'>,
  taskId: string,
  runId: string,
  stopping: boolean,
  error: unknown,
  setStatus: (change: RunStatusChange) => Promise<void>,
): Promise<void> {
  if (error instanceof AuthRequired) {
    await setStatus({
      runId,
      status: 'failed',
      error: `auth_required: ${error.message}`,
      failure: { kind: 'auth', cause: error },
    });
    return;
  }
  const state = ctx.ledger.run(taskId, runId).status;
  if (stopping) await setStatus({ runId, status: 'stopped' });
  else if (state !== 'cancelled' && state !== 'interrupted') {
    await setStatus({
      runId,
      status: 'failed',
      error: errorMessage(error),
      failure: { kind: 'unexpected', cause: error },
    });
  }
}

/**
 * Called on the ledger draft that settles `run`: a completed run keeps the opening of its final
 * `answer` (`TaskRun.answerPreview`), and a completed or failed run, or one a restart settled
 * (recovery.ts), is unread until the person opens its task. A stopped or cancelled run was ended
 * by the person, so it leaves nothing to see.
 */
export function markSettledResult(run: TaskRun, answer: string): void {
  const preview = run.status === 'completed' ? answerPreview(answer) : undefined;
  if (preview !== undefined) run.answerPreview = preview;
  if (UNREAD.has(run.status)) run.unread = true;
}

/** The result fields `markSettledResult` saved on `run`, as its status event carries them. */
export function settledResultData(run: TaskRun): Pick<RunStatusData, 'answerPreview' | 'unread'> {
  return {
    ...(run.answerPreview === undefined ? {} : { answerPreview: run.answerPreview }),
    ...(run.unread ? { unread: true as const } : {}),
  };
}

/**
 * The opening of `answer` as one paragraph (every run of whitespace, line breaks included, becomes
 * one space), cut with an ellipsis to fit `ANSWER_PREVIEW_CHARS`; undefined when it has no text.
 */
function answerPreview(answer: string): string | undefined {
  const paragraph = answer.replace(/\s+/g, ' ').trim();
  if (!paragraph) return undefined;
  if (paragraph.length <= ANSWER_PREVIEW_CHARS) return paragraph;
  const opening = createClamp().text(paragraph, ANSWER_PREVIEW_CHARS - 1);
  return `${opening.trimEnd()}…`;
}
