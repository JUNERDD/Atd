import { useEffect, type Dispatch, type SetStateAction } from 'react';
import type { TaskQueueWithdrawn } from '../../client/contract';
import { restoreQueue } from '../composer-editor/restore-queue';
import type { ComposerDrafts } from './use-composer-memory';

/** The panel's draft owner while it is mounted (`useWithdrawnQueue`). */
const pageListeners = new Set<(event: TaskQueueWithdrawn) => void>();

/**
 * Returns what a Stop in this page withdrew from a task's queue to that task's draft, as a native
 * Stop's `task.queueWithdrawn` does; a task menu's Stop reports here, whatever view shows it.
 */
export function restoreWithdrawnQueue(event: TaskQueueWithdrawn) {
  for (const listener of pageListeners) listener(event);
}

/** A Stop, native or from a task menu, may target any conversation, regardless of the panel's view. */
export function useWithdrawnQueue(setDrafts: Dispatch<SetStateAction<ComposerDrafts>>) {
  useEffect(() => {
    const restore = ({ taskId, unsent }: TaskQueueWithdrawn) => {
      if (!unsent.steering.length && !unsent.followUp.length) return;
      setDrafts((previous) => ({
        ...previous,
        [taskId]: restoreQueue(previous[taskId] ?? { text: '', chips: [] }, unsent),
      }));
    };
    pageListeners.add(restore);
    const stopNative = window.desktop?.onTaskQueueWithdrawn?.(restore);
    return () => {
      pageListeners.delete(restore);
      stopNative?.();
    };
  }, [setDrafts]);
}
