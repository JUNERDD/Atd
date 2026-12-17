import type { TaskRun } from '@atd/agent-contracts';
import type { Ledger } from '../ledger.js';

/**
 * Acceptance queues the next step while its predecessor is still running. Starting it needs
 * the committed completion as well. A restart can recover this one accepted step, never
 * recreate a plan from history or repeat a step that already has a receipt.
 */
export function canStartQueuedRun(ledger: Ledger, taskId: string, run: TaskRun): boolean {
  if (!run.voiceStep && !run.voiceContinuation) return true;
  const { runs } = ledger.task(taskId);
  const pending = runs.at(-1);
  const step = pending?.voiceStep ?? pending?.voiceContinuation;
  const turn = pending?.voice;
  if (
    !pending ||
    pending.id !== run.id ||
    pending.status !== 'queued' ||
    !step ||
    turn?.kind !== 'call' ||
    pending.voiceStep?.receipt ||
    pending.voiceContinuation?.halt ||
    pending.voiceIntermediate ||
    pending.voiceOpen
  )
    return false;

  // The root and accepted steps are contiguous in one task. Forks copy runs, but their
  // operation ids still belong to the original task.
  const first = runs.length - step.index - 2;
  for (let index = first; index < runs.length; index++) {
    const item = runs[index];
    if (!item || item.voice?.kind !== 'call') return false;
    const accepted = ledger.operation(item.operationId);
    if (
      accepted?.taskId !== taskId ||
      accepted.runId !== item.id ||
      item.voice.sessionId !== turn.sessionId ||
      item.voice.turnId !== turn.turnId ||
      item.voiceStep?.halt ||
      (item !== pending && (item.status !== 'completed' || !item.voiceIntermediate))
    )
      return false;
    if (index === first) {
      if (item.id !== step.planId || item.voiceStep || item.voiceContinuation) return false;
      continue;
    }
    const prior = runs[index - 1];
    const current = item.voiceStep ?? item.voiceContinuation;
    if (
      !prior ||
      !current ||
      (item.voiceContinuation && (item !== pending || item.voiceStep)) ||
      !!prior.voiceStep?.continueWithAgent !== !!item.voiceContinuation ||
      !item.snapshot.fromCommand ||
      item.voice.expectedRunId !== prior.id ||
      current.planId !== step.planId ||
      current.index !== index - first - 1
    )
      return false;
    const dispatch = prior.voiceStep?.plugin?.dispatch;
    const receipt = prior.voiceStep?.receipt;
    if (dispatch === 'runtime') {
      if (receipt !== 'returned' && receipt !== 'text') return false;
    } else if (dispatch === 'view' || dispatch === 'surface') {
      if (receipt !== 'shown') return false;
    } else if (receipt) return false;
    if (
      (item.voiceStep?.source === 'previous' || item.voiceContinuation) &&
      (!prior.voiceStep || current.sourceRunId !== prior.id || (receipt && receipt !== 'text'))
    )
      return false;
  }
  return true;
}
