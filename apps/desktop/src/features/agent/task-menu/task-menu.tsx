import { useRef } from 'react';
import { Copy, Ellipsis, Pencil, Pin, PinOff, Square, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import type { AgentTask, RunStatus } from '../../../client/agent/task-schema';
import { isActive } from '../../../client/agent/task-schema';
import { IconButton } from '../../../components/icon-button';
import { ItemMenuItem, ItemMenuSeparator } from '../../../components/item-menu';
import { PluginMenuItems } from '../../plugins/plugin-source';
import { pluginItems, runEntry, useSlotItems } from '../../plugins/slot-entries';

/** What a task's menus do to it; `useTaskActions` performs them and owns the dialogs they open. */
export type TaskMenuActions = {
  /** Pins an unpinned task, unpins a pinned one. */
  togglePin: (task: AgentTask) => void;
  rename: (task: AgentTask) => void;
  copyId: (task: AgentTask) => void;
  /** Stops the latest run; the messages still queued for it return to the task's draft. */
  stop: (task: AgentTask) => void;
  delete: (task: AgentTask) => void;
};

/** A run that Stop ends: one that starts, works or waits, not one already stopping or settled. */
function canStop(status: RunStatus | undefined): boolean {
  return isActive(status) && status !== 'stopping';
}

/**
 * A task's actions, shown by its More dropdown (`TaskMoreMenu`) and by the right-click menu
 * (`item-menu.tsx`) of the history row or home card that lists it. The plugin entries of the
 * `itemMenu:session` slot follow Copy session ID in their own group, before Delete.
 */
export function TaskMenuItems({ task, actions }: { task: AgentTask; actions: TaskMenuActions }) {
  const { t } = useTranslation('tasks');
  const status = task.runs.at(-1)?.status;
  const plugins = pluginItems(useSlotItems('itemMenu:session'));
  return (
    <>
      {canStop(status) && (
        <>
          <ItemMenuItem onSelect={() => actions.stop(task)}>
            <Square />
            {t('history.stop')}
          </ItemMenuItem>
          <ItemMenuSeparator />
        </>
      )}
      <ItemMenuItem onSelect={() => actions.togglePin(task)}>
        {task.pinned ? <PinOff /> : <Pin />}
        {task.pinned ? t('history.unpin') : t('history.pin')}
      </ItemMenuItem>
      <ItemMenuItem onSelect={() => actions.rename(task)}>
        <Pencil />
        {t('history.rename')}
      </ItemMenuItem>
      <ItemMenuItem onSelect={() => actions.copyId(task)}>
        <Copy />
        {t('history.copyId')}
      </ItemMenuItem>
      {plugins.length > 0 && (
        <>
          <ItemMenuSeparator />
          <PluginMenuItems
            items={plugins}
            onRun={(command) => runEntry(command, { entity: 'session', id: task.id })}
          />
        </>
      )}
      <ItemMenuSeparator />
      <ItemMenuItem
        variant="destructive"
        disabled={isActive(status)}
        onSelect={() => actions.delete(task)}
      >
        <Trash2 />
        {t('history.delete')}
      </ItemMenuItem>
    </>
  );
}

/**
 * A task's More button and its dropdown. Rename and Delete wait until the dropdown has closed and
 * skip returning focus to the button, so the dialog they open takes focus.
 */
export function TaskMoreMenu({
  task,
  actions,
  className,
  size = 'icon-sm',
}: {
  task: AgentTask;
  actions: TaskMenuActions;
  className?: string | undefined;
  size?: 'icon-sm' | 'icon-xs';
}) {
  const { t } = useTranslation('tasks');
  const pendingAction = useRef<(() => void) | null>(null);
  const deferred: TaskMenuActions = {
    ...actions,
    rename: (target) => {
      pendingAction.current = () => actions.rename(target);
    },
    delete: (target) => {
      pendingAction.current = () => actions.delete(target);
    },
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={t('history.more')}
          aria-label={t('history.moreActionsFor', { title: task.title })}
          className={className}
          size={size}
          tooltip={false}
        >
          <Ellipsis />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          const action = pendingAction.current;
          pendingAction.current = null;
          if (!action) return;
          event.preventDefault();
          action();
        }}
      >
        <TaskMenuItems task={task} actions={deferred} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
