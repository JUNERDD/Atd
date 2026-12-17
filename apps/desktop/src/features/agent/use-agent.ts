import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { queryOptions, replaceEqualDeep, useQuery } from '@tanstack/react-query';
import type { AgentSnapshot, TaskDetail, TaskState } from '../../client/agent/bridge';
import { applyTranscriptPatch } from '../../client/agent/transcript-schema';
import { showErrorToast } from '../../components/toast-store';
import i18n from '../../i18n';
import { bridgeKeys, newerAgentSnapshot, wireAgentBridge } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { shareBlocks } from './share-blocks';

const EMPTY_COMMANDS: AgentSnapshot['commands'] = [];
const selectCommands = (snapshot: AgentSnapshot) => snapshot.commands;

export function agentApi() {
  if (!window.desktop?.agent) throw new Error(i18n.t('panel:errors.openDesktopApp'));
  return window.desktop.agent;
}

function agentSnapshotQuery() {
  const bridge = window.desktop?.agent;
  return queryOptions({
    queryKey: bridgeKeys.agentSnapshot,
    queryFn: () => {
      if (!bridge) throw new Error(i18n.t('panel:errors.openDesktopApp'));
      wireAgentBridge(bridge);
      // A snapshot pushed while the read ran may be newer than its answer.
      return bridge
        .get()
        .then((next) =>
          newerAgentSnapshot(
            queryClient.getQueryData<AgentSnapshot>(bridgeKeys.agentSnapshot),
            next,
          ),
        );
    },
    enabled: Boolean(bridge),
    // Pushes keep the snapshot current, so it never needs a refetch.
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

/**
 * The agent snapshot (commands and tasks), shared by every caller in the window and kept current
 * by the bridge's pushes. A failed read, and a snapshot error, show their toasts once. `reading`
 * holds while the first read is under way, before any snapshot.
 */
export function useAgent(): { snapshot: AgentSnapshot | null; reading: boolean } {
  const { data, isLoading } = useQuery(agentSnapshotQuery(), queryClient);
  return { snapshot: data ?? null, reading: isLoading };
}

/** Seeds the cached agent snapshot outside React before the panel renders its first frame. */
export function readAgentSnapshot(): Promise<AgentSnapshot> {
  return queryClient.fetchQuery(agentSnapshotQuery());
}

/** The command list, notifying callers only when its selected data changes. */
export function useAgentCommands(): AgentSnapshot['commands'] {
  const { data } = useQuery({ ...agentSnapshotQuery(), select: selectCommands }, queryClient);
  return data ?? EMPTY_COMMANDS;
}

function mergeState(detail: TaskDetail, state: TaskState): TaskDetail {
  return replaceEqualDeep(detail, {
    ...detail,
    ...state,
    revision: detail.revision,
    blocks: detail.blocks,
  });
}

/**
 * The detail of task `taskId`, which the page then holds: its transcript follows the stream. The
 * page holds one task at a time (`TaskClient.detail`), so a view that showed another task over
 * this one (a side chat) takes the hold back by changing `epoch`, which loads the task again; the
 * last detail stays meanwhile, so what shows it keeps its scroll offset and expanded rows. A detail
 * the caller already has for the task (`initial`, a send's result) shows until the load lands, so
 * a conversation a send opened shows at once, with its title and message, not a placeholder.
 */
export function useTaskDetail(
  taskId: string | null,
  epoch = 0,
  initial: TaskDetail | null = null,
  hold?: string,
): { detail: TaskDetail | null } {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  if (detail && detail.task.id !== taskId) setDetail(null);
  // The latest detail across loads: a reload of the same task keeps its unchanged blocks.
  const held = useRef<TaskDetail | null>(null);
  const lastEpoch = useRef(epoch);
  const initialRef = useRef(initial);
  useLayoutEffect(() => {
    initialRef.current = initial;
  });
  useEffect(() => {
    const epochChanged = lastEpoch.current !== epoch;
    lastEpoch.current = epoch;
    if (!taskId || !window.desktop?.agent) {
      held.current = null;
      return;
    }
    if (held.current?.task.id !== taskId) held.current = null;
    const bridge = window.desktop.agent;
    let active = true;
    let seq = 0;
    let current: TaskDetail | null = null;
    let queuedState: TaskState | null = null;
    let waitingForSeed = false;
    let frame = 0;

    const commit = () => {
      frame = 0;
      setDetail(current);
    };
    // `current` always takes each update at once, so the revision chain stays exact. Seeds and task
    // state commit immediately (carrying any pending patches); streamed transcript patches commit
    // at most once per animation frame, sparing a render per token.
    const publish = (next: TaskDetail, streamed = false) => {
      current = next;
      held.current = next;
      waitingForSeed = false;
      if (!streamed) {
        cancelAnimationFrame(frame);
        commit();
      } else if (!frame) frame = requestAnimationFrame(commit);
    };

    const seed = () => {
      const request = ++seq;
      waitingForSeed = true;
      const load = hold
        ? bridge.holdTaskDetail
          ? bridge.holdTaskDetail(hold, taskId)
          : Promise.reject(new Error('Task detail holds are unavailable.'))
        : bridge.detail(taskId);
      void load.then(
        (value) => {
          if (!active || request !== seq) return;
          const state = queuedState;
          queuedState = null;
          const previous = current ?? held.current;
          const loaded =
            previous?.task.id === value.task.id
              ? { ...value, blocks: shareBlocks(previous.blocks, value.blocks) }
              : value;
          publish(state && state.task.id === taskId ? mergeState(loaded, state) : loaded);
        },
        (error) => {
          if (!active || request !== seq) return;
          waitingForSeed = false;
          showErrorToast(error);
        },
      );
    };

    const unsubscribe = bridge.onChange((event) => {
      if (event.type === 'task' && event.state.task.id === taskId) {
        if (!current) queuedState = event.state;
        else publish(mergeState(current, event.state));
        return;
      }
      if (event.type !== 'transcript' || event.patch.taskId !== taskId) return;
      // A seed in flight already returns a snapshot at least as new as this patch; patches that
      // land between that snapshot and the next event surface as a revision gap and reseed once.
      if (waitingForSeed) return;
      if (!current) {
        seed();
        return;
      }
      const patched = applyTranscriptPatch(
        { revision: current.revision, blocks: current.blocks },
        event.patch,
      );
      if (!patched) {
        seed();
        return;
      }
      // A snapshot patch replaces the whole transcript; its unchanged blocks stay as they were.
      const blocks = event.patch.snapshot
        ? shareBlocks(current.blocks, patched.blocks)
        : patched.blocks;
      publish({ ...current, revision: patched.revision, blocks }, true);
    });
    const fresh =
      !epochChanged && initialRef.current?.task.id === taskId ? initialRef.current : null;
    if (fresh) publish(fresh);
    else seed();
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      unsubscribe();
      if (hold) bridge.releaseTaskHold?.(hold);
    };
  }, [taskId, epoch, hold]);
  if (detail?.task.id === taskId) return { detail };
  return { detail: initial?.task.id === taskId ? initial : null };
}
