import { isActiveStatus, type CancelRunResponse } from '@atd/agent-contracts';
import type { AttachmentLoads } from '../run-attachments.js';
import type { RunnerContext, TaskRunner } from '../task-runner.js';

export interface CancelRunDeps {
  ctx: RunnerContext;
  attachments: AttachmentLoads;
  existingRunner: (taskId: string) => TaskRunner | undefined;
  runnerFor: (taskId: string) => TaskRunner;
}

/**
 * Stops a run and returns the queued messages it withdrew, undelivered: a started run's (the
 * runner's `abort`), or, for a run that has not started, what a lite run kept for it
 * (tasks/held-queue.ts); nothing else queues before a run starts.
 */
export async function cancelRun(
  deps: CancelRunDeps,
  taskId: string,
  runId: string,
): Promise<CancelRunResponse> {
  const { ledger, events } = deps.ctx;
  const run = ledger.run(taskId, runId);
  const nothingQueued = { steering: [], followUp: [] };
  if (run.status === 'queued') {
    deps.attachments.stop(runId);
    await ledger.change((data) => {
      const task = data.tasks.find((item) => item.id === taskId);
      const item = task?.runs.find((entry) => entry.id === runId);
      if (item) {
        item.status = 'cancelled';
        item.error = '';
      }
      if (task) task.updatedAt = new Date().toISOString();
    });
    events.publish({
      taskId,
      runId,
      executionId: `root:${runId}`,
      type: 'run.status',
      data: { status: 'cancelled', error: '' },
    });
    const kept = deps.existingRunner(taskId)?.pending.held.withdraw() ?? [];
    return { task: ledger.task(taskId), unsent: { steering: [], followUp: kept } };
  }
  if (!isActiveStatus(run.status)) return { task: ledger.task(taskId), unsent: nothingQueued };
  await ledger.change((data) => {
    const item = data.tasks
      .find((entry) => entry.id === taskId)
      ?.runs.find((entry) => entry.id === runId);
    if (item) item.status = 'stopping';
  });
  events.publish({
    taskId,
    runId,
    executionId: `root:${runId}`,
    type: 'run.status',
    data: { status: 'stopping', error: '' },
  });
  const unsent = await deps.runnerFor(taskId).abort(runId);
  return { task: ledger.task(taskId), unsent };
}
