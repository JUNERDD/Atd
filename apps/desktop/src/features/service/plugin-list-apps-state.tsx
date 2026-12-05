import { AppConfirmDialog } from '../apps/app-dialogs';
import { useAppActions } from '../apps/use-app-actions';
import { useAppConfirmations } from '../apps/use-app-confirmations';
import { useAppPins } from '../apps/use-app-pins';
import { useApps } from '../apps/use-apps';

/**
 * The apps of the Extensions list (C38 §10): `/v1/apps` rather than the plugins, so an app whose
 * migration did not finish is listed too, with the writes its cards' menus run and the
 * confirmations in front of them. `dialog` shows those confirmations wherever the list renders.
 */
export function usePluginListApps() {
  const { apps, loading, error, retry } = useApps();
  const actions = useAppActions();
  const confirmations = useAppConfirmations(actions);
  const pins = useAppPins();
  return {
    apps,
    loading,
    error,
    retry,
    controls: { actions, confirmations, pins },
    dialog: (
      <AppConfirmDialog confirmation={confirmations.confirmation} onClose={confirmations.close} />
    ),
  };
}

export type PluginListApps = ReturnType<typeof usePluginListApps>;
