import { isActiveStatus, type CancelRunResponse } from '@atd/agent-contracts';
import type { AttachmentLoads } from '../run-attachments.js';
import type { TaskRunner, RunnerContext } from '../task-runner.js';

/**
 * Stops a run and returns the queued messages it withdrew, undelivered: a started run's (the
 * runner's `abort`), or, for a run that has not started, what a lite run kept for it
 * (tasks/held-queue.ts); nothing else queues before a run starts.
 */
export async function cancelTaskRun(
  ctx: RunnerContext,
  attachments: AttachmentLoads,
  runner: (create: boolean) => TaskRunner | undefined,
  taskId: string,
  runId: string,
): Promise<CancelRunResponse> {
  const ledger = ctx.ledger;
  const run = ledger.run(taskId, runId);
  const nothingQueued = { steering: [], followUp: [] };
  if (!isActiveStatus(run.status)) return { task: ledger.task(taskId), unsent: nothingQueued };
  if (run.status === 'queued') attachments.stop(runId);
  // An acceptance or a running-status write may already be ahead of Stop. Decide from
  // the draft, cancelling the accepted handoff in the same write as its predecessor.
  const { stopping, cancelled } = await ledger.change((data) => {
    const task = data.tasks.find((entry) => entry.id === taskId);
    const item = task?.runs.find((entry) => entry.id === runId);
    const cancelled: string[] = [];
    const stopping = !!item && isActiveStatus(item.status) && item.status !== 'queued';
    if (stopping) item.status = 'stopping';
    const next = task?.runs.at(-1);
    if (item?.status === 'queued') cancelled.push(item.id);
    if (
      next?.status === 'queued' &&
      (next.voiceStep || next.voiceContinuation) &&
      next.voice?.expectedRunId === runId
    )
      cancelled.push(next.id);
    if (task && (stopping || cancelled.length)) {
      for (const entry of task.runs) {
        if (!cancelled.includes(entry.id)) continue;
        entry.status = 'cancelled';
        entry.error = '';
      }
      task.updatedAt = new Date().toISOString();
    }
    return { stopping, cancelled };
  });
  if (cancelled.length) {
    for (const id of cancelled) attachments.stop(id);
    ctx.spoken.discardRuns(cancelled);
  }
  const announce = (id: string, status: 'stopping' | 'cancelled') => {
    ctx.events.publish({
      taskId,
      runId: id,
      executionId: `root:${id}`,
      type: 'run.status',
      data: { status, error: '' },
    });
  };
  if (stopping) announce(runId, 'stopping');
  for (const id of cancelled) announce(id, 'cancelled');
  let unsent: CancelRunResponse['unsent'] = nothingQueued;
  if (stopping) {
    const active = runner(true);
    if (!active) throw new Error('The task runner is unavailable.');
    unsent = await active.abort(runId);
  } else if (cancelled.length) {
    unsent = { steering: [], followUp: runner(false)?.pending.held.withdraw() ?? [] };
  }
  return { task: ledger.task(taskId), unsent };
}
