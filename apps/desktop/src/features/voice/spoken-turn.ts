import { isPluginDispatchRun } from '@atd/agent-contracts';
import type { AgentBridge, SubmitRequest } from '../../client/agent/bridge';
import { isActive, type TaskRun } from '../../client/agent/task-schema';
import type { VoiceEvent, VoiceIncoming, VoiceSession } from '../../client/voice-contract';
import type { useTaskPanel } from '../agent/use-task-panel';
import { askInput } from '../agent/light-capture';

export type QueueMode = NonNullable<SubmitRequest['voiceQueue']>;
export type QueueOffer = 'idle' | 'busy' | 'blocked';
export function queueOffer(run: TaskRun | undefined, pending: boolean): QueueOffer {
  if (!run || !isActive(run.status)) return 'idle';
  if (isPluginDispatchRun(run)) return 'blocked';
  return run.status === 'running' && !pending && !run.snapshot.lite ? 'busy' : 'blocked';
}
export type VoiceContext = VoiceIncoming;
export type Destination = Pick<SubmitRequest, 'policy' | 'taskId'> & {
  expectedRunId: string | null;
  title?: string;
  queue: QueueOffer;
};
type Panel = ReturnType<typeof useTaskPanel>;
export function destination(bound: Panel['bound'], policy: Panel['policy']): Destination {
  return {
    policy,
    queue: queueOffer(bound.task?.runs.at(-1), Boolean(bound.requests.length)),
    title: bound.task?.title ?? '',
    taskId: bound.task?.id ?? null,
    expectedRunId: bound.task?.runs.at(-1)?.id ?? null,
  };
}

export type Turn = VoiceSession & { operationId: string; text: string };
export function finalTurn(event: Extract<VoiceEvent, { kind: 'final' }>): Turn | null {
  const text = event.text.trim();
  if (!text) return null;
  return {
    sessionId: event.sessionId,
    turnId: event.turnId,
    operationId: event.operationId,
    text,
  };
}

export type HeldSubmitAgent = {
  submitHeld: NonNullable<AgentBridge['submitHeld']>;
  releaseTaskHold: NonNullable<AgentBridge['releaseTaskHold']>;
};

export type CallAgentBridge = HeldSubmitAgent & {
  voiceNavigation: NonNullable<AgentBridge['voiceNavigation']>;
};

export function submitTurn(
  agent: Pick<HeldSubmitAgent, 'submitHeld'>,
  key: string,
  kind: 'call' | 'panelAsk',
  target: Destination,
  turn: Turn,
  context: VoiceContext,
  mode?: QueueMode,
) {
  const { sessionId, turnId, text, operationId } = turn;
  const { taskId, expectedRunId, policy } = target;
  return agent.submitHeld(key, {
    invocationId: operationId,
    ...(mode ? { voiceQueue: mode } : {}),
    taskId,
    policy,
    commandId: null,
    commandRevision: null,
    savedRun: null,
    input: { ...askInput(text, context.context), files: context.files ?? [] },
    voice: { kind, sessionId, turnId, expectedRunId },
  });
}
