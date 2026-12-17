import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { conversationDefaults, rootExecutionId } from '@atd/agent-contracts';
import type { AgentBridge } from '../../client/agent/bridge';
import type { ConfirmationRequest } from '../../client/agent/permission-schema';
import i18n from '../../i18n';
import { isWindowVisible, onPageVisibilityChange, onWindowActive } from '../../window-state';
import type { useTaskPanel } from '../agent/use-task-panel';
import type { ApprovalInterceptor } from '../agent/transcript/approval-interceptor';
import { scopeKey } from '../agent/transcript/permission-copy';
import { usePluginViewStack } from '../plugins/host-view/plugin-view-store';
import { VoicePluginNavigation } from './open-voice-plugin';

type Bound = ReturnType<typeof useTaskPanel>['bound'];

function binding({ taskId, task, hidden, unsaved }: Bound) {
  if (hidden || unsaved || !task || task.id !== taskId) return;
  const run = task.runs.at(-1);
  const step = run?.voiceStep;
  const plugin = step?.plugin;
  if (
    !run?.snapshot.fromCommand ||
    (run.status !== 'awaiting_confirmation' && run.status !== 'running') ||
    run.voice?.kind !== 'call' ||
    !step ||
    (plugin?.dispatch !== 'view' && plugin?.dispatch !== 'surface') ||
    conversationDefaults(task.runs)?.id !== step.planId
  )
    return;
  const key = JSON.stringify([
    taskId,
    run.id,
    run.invocationId,
    run.voice.sessionId,
    run.voice.turnId,
    step.planId,
    step.index,
    step.commandId,
    step.revision,
    plugin.pluginId,
    plugin.revision,
    plugin.fingerprint,
    plugin.dispatch,
    plugin.destination,
  ]);
  return { key, taskId, run };
}

function foreground() {
  return (
    document.documentElement.dataset.windowActive !== 'false' &&
    isWindowVisible() &&
    document.hasFocus()
  );
}

type Ticket = {
  key: string;
  input: string;
  request: ConfirmationRequest;
  navigation: VoicePluginNavigation;
  timer: ReturnType<typeof setTimeout>;
  presenting?: 'pane' | 'window';
};

/** A fresh Allow once in this task is the only way to arm a post-call presentation.
 * The approval reply and the task patch can arrive in either order. Neither alone
 * can open anything, including when revisiting a task with a pending voiceOpen. */
export function useTaskVoiceNavigation(
  bound: Bound,
  voiceNavigation: AgentBridge['voiceNavigation'],
): ApprovalInterceptor | null {
  const target = voiceNavigation ? binding(bound) : undefined;
  const stack = usePluginViewStack();
  const current = useRef<Ticket | null>(null);
  const [accepted, setAccepted] = useState<Ticket | null>(null);
  const cancel = useCallback(() => {
    const ticket = current.current;
    if (!ticket) return;
    current.current = null;
    clearTimeout(ticket.timer);
    ticket.navigation.close();
    setAccepted(null);
  }, []);

  useLayoutEffect(() => {
    // Once dispatched, the shell checks key-window ownership until the window
    // is shown. Showing that window itself resigns the panel's key status.
    const check = () => {
      if (current.current?.presenting !== 'window' && !foreground()) cancel();
    };
    const active = onWindowActive(check);
    const visible = onPageVisibilityChange(check);
    window.addEventListener('blur', check);
    return () => {
      active();
      visible();
      window.removeEventListener('blur', check);
      cancel();
    };
  }, [cancel]);

  const pending = bound.requests.find((request) => request.runId === target?.run.id);
  useLayoutEffect(() => {
    const ticket = current.current;
    if (!ticket) return;
    if (
      !voiceNavigation ||
      !target ||
      ticket.key !== target.key ||
      ticket.input !== target.run.snapshot.input.text ||
      (pending &&
        (ticket.presenting ||
          pending.id !== ticket.request.id ||
          pending.revision !== ticket.request.revision)) ||
      (!ticket.presenting && stack.length) ||
      (ticket.presenting !== 'window' && !foreground())
    )
      return cancel();
    if (pending || accepted !== ticket) return;
    ticket.navigation.follow(target.taskId, target.run, voiceNavigation, {
      fromTask: true,
      begin(kind) {
        if (current.current !== ticket || !foreground()) return false;
        ticket.presenting = kind;
        return true;
      },
    });
  });

  if (
    !target ||
    stack.length ||
    target.run.voiceOpen ||
    pending?.kind !== 'confirmation' ||
    pending.taskId !== target.taskId ||
    pending.executionId !== rootExecutionId(target.run.id) ||
    pending.toolCallId !== target.run.invocationId ||
    scopeKey(pending) !== 'permission.scope.runPluginCommand'
  )
    return null;
  return {
    matches(candidate) {
      return (
        candidate.id === pending.id &&
        candidate.taskId === pending.taskId &&
        candidate.runId === pending.runId &&
        candidate.toolCallId === pending.toolCallId &&
        candidate.revision === pending.revision &&
        candidate.detail === pending.detail
      );
    },
    async approve(send: () => Promise<void>) {
      // A successful reply leaves the card disabled until the service removes
      // it. A click during focus transfer hasn't sent a reply and must be retryable.
      if (!foreground()) throw new Error(i18n.t('voice:call.retryInFront'));
      if (current.current) throw new Error(i18n.t('voice:call.check'));
      const ticket: Ticket = {
        key: target.key,
        input: target.run.snapshot.input.text,
        request: pending,
        navigation: new VoicePluginNavigation(),
        timer: setTimeout(cancel, 40000),
      };
      current.current = ticket;
      try {
        await send();
        if (current.current === ticket) setAccepted(ticket);
      } catch (error) {
        if (current.current === ticket) cancel();
        throw error;
      }
    },
  };
}
