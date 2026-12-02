import { AppConfirmDialog } from './app-dialogs';
import { useAppActions } from './use-app-actions';
import { useAppConfirmations } from './use-app-confirmations';

/**
 * Delete for an app where its plugin is shown as a plugin (its plugin page, C38 §10): the app's
 * own confirmation, then `DELETE /v1/apps/:id` and `userApp.clearData {forget: true}`
 * (`useAppActions().remove`), never the plugin uninstall, which the service refuses for an app's
 * plugin. `dialog` renders the confirmation; `onDeleted` runs once the delete landed.
 */
export function useAppDelete(onDeleted: () => void) {
  const actions = useAppActions();
  const confirmations = useAppConfirmations(actions, onDeleted);
  return {
    /** A write for this app is running. */
    busy: (appId: string) => actions.busy.has(appId),
    confirm: confirmations.confirmDelete,
    dialog: (
      <AppConfirmDialog confirmation={confirmations.confirmation} onClose={confirmations.close} />
    ),
  };
}
