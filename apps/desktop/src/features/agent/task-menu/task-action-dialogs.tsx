import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@atd/ui/components/alert-dialog';
import type { AgentTask } from '../../../client/agent/task-schema';
import { RenameTaskDialog } from '../rename-task-dialog';

/**
 * A task a dialog acts on. It stays set after the dialog closes, so the exit animation keeps the
 * dialog's content.
 */
export type DialogTask = { task: AgentTask; open: boolean };

/** The rename form and the delete confirmation a task menu opens (`useTaskActions`). */
export function TaskActionDialogs({
  renaming,
  deleting,
  onRenaming,
  onDeleting,
  onDelete,
}: {
  renaming: DialogTask | null;
  deleting: DialogTask | null;
  onRenaming: (renaming: DialogTask) => void;
  onDeleting: (deleting: DialogTask) => void;
  onDelete: (task: AgentTask) => void;
}) {
  const { t } = useTranslation('tasks');
  return (
    <>
      {renaming && (
        <RenameTaskDialog
          task={renaming.task}
          open={renaming.open}
          onOpenChange={(open) => onRenaming({ task: renaming.task, open })}
        />
      )}
      <AlertDialog
        open={deleting?.open ?? false}
        onOpenChange={(open) => {
          if (deleting) onDeleting({ task: deleting.task, open });
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('history.deleteTitle', { title: deleting?.task.title ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('history.deleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('history.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (deleting) onDelete(deleting.task);
              }}
            >
              {t('history.deleteAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
