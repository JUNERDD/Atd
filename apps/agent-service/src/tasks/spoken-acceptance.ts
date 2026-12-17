import {
  conversationDefaults,
  type AgentTask,
  type SubmitTaskRequest,
  type TaskRun,
} from '@atd/agent-contracts';
import { ConflictError } from '../errors.js';

/** Voice never creates a replacement conversation when its destination disappeared. */
export function checkSpokenTarget(
  request: SubmitTaskRequest,
  task: AgentTask | null,
  behind?: string,
) {
  const turn = request.voice;
  if (!turn) return;
  if (
    request.branchBefore ||
    (turn.expectedRunId === null ? !!task : !task || task.runs.at(-1)?.id !== turn.expectedRunId)
  )
    throw new ConflictError('The conversation changed. Review the transcript before sending.');
  if (behind && (behind !== turn.expectedRunId || task?.runs.at(-1)?.status !== 'running'))
    throw new ConflictError('The previous command is no longer running.');
}

export function sameSpokenTurn(run: TaskRun, request: SubmitTaskRequest) {
  const turn = request.voice;
  return turn && run.voice?.sessionId === turn.sessionId && run.voice.turnId === turn.turnId;
}

export function submissionDefaults(task: AgentTask | undefined, request: SubmitTaskRequest) {
  if (!task || request.fromCommand || request.branchBefore) return task?.runs.at(-1);
  return conversationDefaults(task.runs);
}
