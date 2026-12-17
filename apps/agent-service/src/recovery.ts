import { stat } from 'node:fs/promises';
import { rootExecutionId, type RunStatus } from '@atd/agent-contracts';
import type { ConfirmStore } from './confirms.js';
import type { EventLog } from './event-log.js';
import { Ledger } from './ledger.js';
import type { Logger } from './logging.js';
import { markSettledResult, settledResultData } from './tasks/run-status.js';
import { canStartQueuedRun } from './tasks/spoken-queue.js';

export interface RecoveryReport {
  requeued: string[];
  interrupted: string[];
  unknown: string[];
  /**
   * Pending confirms of the previous process, and desktop capability requests an older build
   * persisted, dropped unanswered.
   */
  droppedConfirms: number;
  droppedCapabilities: number;
}

/**
 * Crash/restart recovery from the ledger and Pi JSONL. Queued runs that never
 * started stay queued; live runs become interrupted (or unknown when even the
 * session file cannot confirm what happened), unread until the person opens
 * them. Nothing is auto-replayed, so no pending request outlives the restart:
 * the tool call awaiting its answer ended with the previous process, and a run
 * that waited on one is interrupted.
 */
export async function recoverService(options: {
  ledger: Ledger;
  events: EventLog;
  confirms: ConfirmStore;
  log: Logger;
}): Promise<RecoveryReport> {
  const { ledger, events, confirms } = options;
  const report: RecoveryReport = {
    requeued: [],
    interrupted: [],
    unknown: [],
    droppedConfirms: await confirms.recover(),
    droppedCapabilities: await dropLegacyCapabilities(ledger),
  };

  // A title request belongs to the previous process; retain its saved fallback without retrying.
  if (ledger.data.tasks.some((task) => task.titleGeneration === 'pending'))
    await ledger.change((data) => {
      for (const task of data.tasks) delete task.titleGeneration;
    });
  // Suggestions still being made belong to it too; saved ones stay with the run they were made for.
  if (ledger.data.tasks.some((task) => task.nextSteps?.status === 'pending'))
    await ledger.change((data) => {
      for (const task of data.tasks)
        if (task.nextSteps?.status === 'pending') delete task.nextSteps;
    });

  for (const task of ledger.data.tasks) {
    for (const run of task.runs) {
      switch (run.status) {
        case 'queued':
          if (!canStartQueuedRun(ledger, task.id, run)) {
            await mark(
              ledger,
              events,
              task.id,
              run.id,
              'interrupted',
              'The previous voice command could not be verified after restart.',
            );
            report.interrupted.push(run.id);
            break;
          }
          report.requeued.push(run.id);
          break;
        case 'awaiting_input':
        case 'awaiting_confirmation':
          await mark(
            ledger,
            events,
            task.id,
            run.id,
            'interrupted',
            'The pending request did not survive the restart.',
          );
          report.interrupted.push(run.id);
          break;
        case 'running':
        case 'stopping': {
          const known = task.sessionFile ? await sessionExists(task.sessionFile) : false;
          if (task.sessionFile && known) {
            await mark(
              ledger,
              events,
              task.id,
              run.id,
              'interrupted',
              'The service restarted mid-run.',
            );
            report.interrupted.push(run.id);
          } else {
            await mark(
              ledger,
              events,
              task.id,
              run.id,
              'unknown',
              'The run outcome could not be established after restart.',
            );
            report.unknown.push(run.id);
          }
          break;
        }
        case 'cancelled':
        case 'completed':
        case 'failed':
        case 'interrupted':
        case 'stopped':
        case 'unknown':
          // Settled before the restart: nothing to recover.
          break;
      }
    }
  }
  return report;
}

/**
 * Clears the desktop capability requests builds before the shell modules persisted. Nothing writes
 * them now and nothing could answer them; their runs were live, so the loop below interrupts them.
 */
async function dropLegacyCapabilities(ledger: Ledger): Promise<number> {
  const dropped = ledger.data.pendingCapabilities.length;
  if (dropped)
    await ledger.change((data) => {
      data.pendingCapabilities = [];
    });
  return dropped;
}

async function sessionExists(sessionFile: string): Promise<boolean> {
  try {
    return (await stat(sessionFile)).isFile();
  } catch {
    return false;
  }
}

async function mark(
  ledger: Ledger,
  events: EventLog,
  taskId: string,
  runId: string,
  status: RunStatus,
  error: string,
): Promise<void> {
  const result = await ledger.change((data) => {
    const task = data.tasks.find((item) => item.id === taskId);
    const run = task?.runs.find((item) => item.id === runId);
    if (!task || !run) return {};
    run.status = status;
    delete run.voiceOpen;
    run.error = error;
    task.updatedAt = new Date().toISOString();
    markSettledResult(run, '');
    return settledResultData(run);
  });
  events.publish({
    taskId,
    runId,
    executionId: rootExecutionId(runId),
    type: 'run.status',
    data: { status, error, ...result },
  });
}
