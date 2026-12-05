import {
  ANSWER_PREVIEW_CHARS,
  isTerminalStatus,
  rootExecutionId,
  type RunStatus,
  type RunStatusData,
  type TaskRun,
} from '@atd/agent-contracts';
import type { RunnerContext } from '../task-runner.js';
import { createClamp } from '../transcript-details/clamp.js';

/** Settled statuses whose result waits for the person to see it (`TaskRun.unread`). */
const UNREAD: ReadonlySet<RunStatus> = new Set(['completed', 'failed', 'interrupted', 'unknown']);

/** One status change of a root run; `answer` is its final answer when it completed. */
export interface RunStatusChange {
  runId: string;
  status: RunStatus;
  error: string;
  answer: string;
}

/**
 * Saves a root run's status, bumping the task's `updatedAt`, and announces it as a `run.status`
 * event. A settled run never changes again, and a stopping one only settles: cleanup from a
 * cancelled tool must not revive its run. What a settled run leaves to see is saved in the same
 * write and travels in the same event, so a client never shows the run settled without it: its
 * suggestions marker (`NextStepJobs.markPending`) and its result (`markSettledResult`).
 */
export async function writeRunStatus(
  ctx: Pick<RunnerContext, 'ledger' | 'events' | 'nextSteps'>,
  taskId: string,
  change: RunStatusChange,
): Promise<void> {
  const { runId, status, error } = change;
  const result = await ctx.ledger.change((data) => {
    const task = data.tasks.find((item) => item.id === taskId);
    const run = task?.runs.find((item) => item.id === runId);
    if (!task || !run || isTerminalStatus(run.status)) return null;
    if (run.status === 'stopping' && !isTerminalStatus(status)) return null;
    run.status = status;
    run.error = error;
    task.updatedAt = new Date().toISOString();
    if (status === 'completed') ctx.nextSteps.markPending(task, run);
    markSettledResult(run, change.answer);
    return settledResultData(run);
  });
  if (!result) return;
  ctx.events.publish({
    taskId,
    runId,
    executionId: rootExecutionId(runId),
    type: 'run.status',
    data: { status, error, ...ctx.nextSteps.statusData(taskId, runId), ...result },
  });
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
