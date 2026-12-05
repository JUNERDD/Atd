import type { AgentTask, RunStatus, TaskRun } from '../../client/agent/task-schema';
import { isCaptureTask, isCommandTask } from '../agent/history-filters';

/** A task the home lists as a card, with the latest run its card describes. */
export interface HomeSession {
  task: AgentTask;
  run: TaskRun;
}

/** Runs a card shows while they start, work, wait on the person or stop. */
const LIVE: ReadonlySet<RunStatus> = new Set([
  'queued',
  'running',
  'awaiting_input',
  'awaiting_confirmation',
  'stopping',
]);
/** Settled runs a card shows until their task is opened (`TaskRun.unread`). */
const RESULTS: ReadonlySet<RunStatus> = new Set(['completed', 'failed', 'interrupted', 'unknown']);

/** The run waits for the person's approval or answer before it can go on. */
export function needsYou(status: RunStatus): boolean {
  return status === 'awaiting_confirmation' || status === 'awaiting_input';
}

/** The run ended without its outcome: it failed, or its process was lost. */
export function endedBadly(status: RunStatus): boolean {
  return status === 'failed' || status === 'interrupted' || status === 'unknown';
}

/**
 * The latest run of a task the home lists: one in progress, or a result nobody opened yet. Side
 * chats belong to their conversation, captures to the HUD, and a task without a run never ran;
 * a stopped or cancelled run leaves the list. A command's result was already delivered where the
 * command ran, so a command task shows only while its run is in progress.
 */
function homeRun(task: AgentTask): TaskRun | null {
  if (task.sideChatOf || isCaptureTask(task)) return null;
  const run = task.runs.at(-1);
  if (!run) return null;
  if (LIVE.has(run.status)) return run;
  if (RESULTS.has(run.status) && run.unread && !isCommandTask(task)) return run;
  return null;
}

/**
 * What the person should look at first: requests waiting on them, then failures, which ask
 * whether to try again, then results to read, then what is still working.
 */
function rankOf(status: RunStatus): number {
  if (needsYou(status)) return 0;
  if (endedBadly(status)) return 1;
  if (status === 'completed') return 2;
  return 3;
}

/** A timestamp for ordering; one that does not parse sorts as the oldest. */
function timeOf(stamp: string): number {
  return Date.parse(stamp) || 0;
}

/** The tasks the home lists, by rank, then by when their latest run started, newest first. */
export function homeSessions(tasks: readonly AgentTask[]): HomeSession[] {
  return tasks
    .flatMap((task) => {
      const run = homeRun(task);
      return run ? [{ task, run }] : [];
    })
    .sort(
      (a, b) =>
        rankOf(a.run.status) - rankOf(b.run.status) ||
        timeOf(b.run.createdAt) - timeOf(a.run.createdAt),
    );
}

/**
 * `sessions` in the order `held` lists their tasks, so cards keep their places while the person
 * is on the list; tasks `held` does not name follow, in their own order, and tasks that left the
 * list drop out of it. Without `held` the list keeps its own order.
 */
export function holdOrder(sessions: HomeSession[], held: readonly string[] | null): HomeSession[] {
  if (!held) return sessions;
  const places = new Map(held.map((id, index) => [id, index]));
  const placeOf = (session: HomeSession) => places.get(session.task.id) ?? held.length;
  return sessions.toSorted((a, b) => placeOf(a) - placeOf(b));
}
