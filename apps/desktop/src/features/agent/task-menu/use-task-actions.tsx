import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentTask } from '../../../client/agent/task-schema';
import { lazyWithPreload } from '../../../lib/lazy-with-preload';
import { agentApi } from '../use-agent';
import { forgetComposerMemory } from '../use-composer-memory';
import { useCopyTaskId } from '../use-copy-task-id';
import { restoreWithdrawnQueue } from '../use-withdrawn-queue';
import type { DialogTask } from './task-action-dialogs';
import type { TaskMenuActions } from './task-menu';

// The dialogs load with the first one opened, so lists in the first chunk do not carry them.
const dialogs = lazyWithPreload(() =>
  import('./task-action-dialogs').then((module) => module.TaskActionDialogs),
);
const TaskActionDialogs = dialogs.Component;

const MENU_SELECTOR = '[data-slot="context-menu-content"], [data-slot="dropdown-menu-content"]';

/**
 * Performs a task menu's actions (`TaskMenuItems`) for a list of tasks: pin, copy the id, stop the
 * latest run, and the rename and delete dialogs, which `dialogs` renders and which open once the
 * menu has closed. A failed request goes to `onError`.
 */
export function useTaskActions(onError: (error: unknown) => void): {
  actions: TaskMenuActions;
  dialogs: ReactNode;
} {
  const [deleting, setDeleting] = useState<DialogTask | null>(null);
  const [renaming, setRenaming] = useState<DialogTask | null>(null);
  const copyId = useCopyTaskId();
  const menuWaitRef = useRef<{ cancel: () => void } | null>(null);
  useEffect(() => () => menuWaitRef.current?.cancel(), []);
  function afterMenuClose(openDialog: () => void) {
    menuWaitRef.current?.cancel();
    void dialogs.preload();
    if (!document.querySelector(MENU_SELECTOR)) {
      openDialog();
      return;
    }
    let frame = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      cancelAnimationFrame(frame);
      clearTimeout(fallback);
      menuWaitRef.current = null;
      openDialog();
    };
    const poll = () => {
      if (!document.querySelector(MENU_SELECTOR)) {
        finish();
        return;
      }
      frame = requestAnimationFrame(poll);
    };
    const fallback = window.setTimeout(finish, 180);
    frame = requestAnimationFrame(poll);
    menuWaitRef.current = {
      cancel: () => {
        settled = true;
        cancelAnimationFrame(frame);
        clearTimeout(fallback);
      },
    };
  }
  const actions: TaskMenuActions = {
    togglePin: (task) => void agentApi().pinTask(task.id, !task.pinned).catch(onError),
    rename: (task) => afterMenuClose(() => setRenaming({ task, open: true })),
    copyId: (task) => void copyId(task),
    stop: (task) => {
      const run = task.runs.at(-1);
      if (!run) return;
      // The service withdraws what was queued for the run; it returns to the task's draft.
      void agentApi()
        .stop(task.id, run.id)
        .then((unsent) => restoreWithdrawnQueue({ taskId: task.id, runId: run.id, unsent }))
        .catch(onError);
    },
    delete: (task) => afterMenuClose(() => setDeleting({ task, open: true })),
  };
  function remove(task: AgentTask) {
    void agentApi()
      .deleteTask(task.id)
      .then(() => forgetComposerMemory(task.id))
      .catch(onError);
  }
  return {
    actions,
    dialogs: (renaming || deleting) && (
      <Suspense fallback={null}>
        <TaskActionDialogs
          renaming={renaming}
          deleting={deleting}
          onRenaming={setRenaming}
          onDeleting={setDeleting}
          onDelete={remove}
        />
      </Suspense>
    ),
  };
}
