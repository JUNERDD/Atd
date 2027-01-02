import { createContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ArgumentValues, CommandDefinition } from '../../client/agent/command-schema';
import { withCapture } from '../../client/agent/command-prepare';
import { readyToRun } from '../../client/agent/command-validation';
import { emptyInput, isActive } from '../../client/agent/task-schema';
import { showToast } from '../../components/toast-store';
import { followAnswer, runWaits } from '../agent/light-answer';
import { agentApi } from '../agent/use-agent';
import { queryClient } from '../../lib/query-client';
import { binary, contentQuery, type Clip } from './records';

type Choices = Record<string, ArgumentValues>;
export const Commands = createContext<{
  commands: CommandDefinition[];
  picked: Choices;
  setPicked: (next: Choices) => void;
} | null>(null);
export const destinations = ['card', 'insertAtCursor', 'copy'] as const;
export type Destination = (typeof destinations)[number];
export interface Request {
  item: Clip;
  command: CommandDefinition;
  values: ArgumentValues;
  destination: Destination;
}

export function offered(item: Clip, commands: CommandDefinition[]) {
  if (binary(item)) return [];
  const ids = item.kind === 'text' ? ['translate', 'polish', 'summarize'] : ['explain'];
  return ids.flatMap((id) =>
    commands.filter(
      (c) =>
        c.id === id &&
        c.enabled &&
        !c.pluginId &&
        !c.dispatch &&
        c.input.source === 'selection' &&
        !c.input.clipboard &&
        c.parameters.every((p) => p.type === 'enum'),
    ),
  );
}

interface Pending {
  stop?: () => void;
  unsubscribe?: () => void;
}

/** Each run owns exactly one snapshot of a record. No selection/clipboard captures
 * happen during preparation, even if the command is edited in another window. */
export function useCommand(output: (text: string, paste: boolean) => Promise<boolean>) {
  const { t } = useTranslation('clipboard');
  const [picked, setPicked] = useState<Choices>({});
  const [request, setRequest] = useState<(Request & { original: string | null }) | null>(null);
  const [text, edit] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const pending = useRef<Pending | null>(null);
  function clear() {
    const old = pending.current;
    pending.current = null;
    old?.unsubscribe?.();
    old?.stop?.();
    setRequest(null);
    edit(null);
    setProblem('');
  }
  useEffect(
    () => () => {
      pending.current?.unsubscribe?.();
      pending.current?.stop?.();
      pending.current = null;
    },
    [],
  );
  function back() {
    clear();
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-search]')?.focus());
  }

  async function start(next: Request) {
    clear();
    const current: Pending = {};
    pending.current = current;
    setRequest({ ...next, original: null });
    const { item, command, values, destination } = next;
    try {
      const original = await queryClient.fetchQuery(contentQuery(item));
      if (pending.current !== current) return;
      setRequest({ ...next, original: original.text });
      const input = withCapture(
        { ...emptyInput(), source: 'selection', arguments: values },
        'selection',
        { text: original.text, capturedAt: new Date(item.copiedAt).toISOString() },
      );
      if (!readyToRun(command, input)) throw new Error();
      const api = agentApi();
      const detail = await api.submit({
        invocationId: crypto.randomUUID(),
        taskId: null,
        policy: null,
        commandId: command.id,
        commandRevision: command.revision,
        savedRun: null,
        input,
        output: { action: destination, review: false },
      });
      const run = detail.task.runs.at(-1);
      if (!run) throw new Error();
      if (isActive(run.status))
        current.stop = () => {
          void api
            .stop(detail.task.id, run.id)
            .catch(() => showToast({ kind: 'warning', text: t('stopFailed') }));
        };
      if (current !== pending.current) {
        current.stop?.();
        return;
      }
      if (run.status === 'awaiting_input' || run.status === 'awaiting_confirmation')
        setProblem(t('waiting'));
      const waiting = api.onChange((event) => {
        if (current === pending.current && runWaits(event, detail.task.id, run.id))
          setProblem(t('waiting'));
      });
      const unsubscribe = followAnswer(detail, {
        end(status, answer) {
          waiting();
          if (current !== pending.current) return;
          delete current.stop;
          if (status !== 'completed' || !answer.trim()) {
            pending.current = null;
            setProblem(t('commandFailed'));
            return;
          }
          setProblem('');
          if (destination === 'card') {
            pending.current = null;
            edit(answer);
            return;
          }
          // Direct delivery skips the card. Keep a failed delivery editable and
          // never let a late reply dismiss a different record's result.
          void output(answer, destination === 'insertAtCursor').then((delivered) => {
            if (current !== pending.current) return;
            pending.current = null;
            if (delivered) back();
            else edit(answer);
          });
        },
      });
      current.unsubscribe = () => {
        waiting();
        unsubscribe();
      };
    } catch {
      if (current !== pending.current) return;
      pending.current = null;
      setProblem(t('commandFailed'));
    }
  }
  return {
    request,
    picked,
    setPicked,
    text,
    edit,
    problem,
    clear,
    back,
    start: (next: Request) => void start(next),
    working: text === null && !problem,
    copy: () => {
      if (text?.trim()) void output(text, false);
    },
    insert: () => {
      if (text?.trim()) void output(text, true);
    },
  };
}
export type CommandState = ReturnType<typeof useCommand>;
