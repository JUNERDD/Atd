import { useLayoutEffect } from 'react';
import { isWindowVisible } from '../../window-state';

/**
 * Tells the shell which task the panel shows (`null` for none), on mount and on every change, so a
 * notification for the task the person is looking at is not sent. The page mounts after the native
 * host is installed, so the first report is never lost.
 */
let currentTask: string | null = null;
const taskChangeListeners = new Set<(previous: string | null, next: string | null) => void>();

export const isTaskSelected = (taskId: string) => taskId === currentTask;
export const isTaskShown = (taskId: string) => isTaskSelected(taskId) && isWindowVisible();

/** Subscribes to changes in the panel's selected task; returns the unsubscribe callback. */
export function onShownTaskChange(
  listener: (previous: string | null, next: string | null) => void,
): () => void {
  taskChangeListeners.add(listener);
  return () => {
    taskChangeListeners.delete(listener);
  };
}

export function useTaskShown(taskId: string | null) {
  useLayoutEffect(() => {
    const previous = currentTask;
    currentTask = taskId;
    if (previous !== taskId) {
      for (const listener of taskChangeListeners) listener(previous, taskId);
    }
    window.desktop?.notifications?.taskShown?.(taskId);
  }, [taskId]);
}
