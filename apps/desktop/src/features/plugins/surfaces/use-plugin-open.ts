import { useEffect } from 'react';
import { showErrorToast } from '../../../components/toast-store';
import { showPanel } from '../../agent/use-panel-window';
import { openPluginView } from '../host-view/plugin-view-store';
import { openPluginSurface } from './open-plugin-surface';

/**
 * Opens what a plugin's runtime asks for (`ui.open` while a command the user started runs, C37),
 * which the service announces only to the panel (`pluginOpen`): a host view in the panel overlay,
 * or a surface where its type shows (`openPluginSurface`), with the context the runtime handed
 * over. A view goes by its item name until its tree names it. Mounted once, by the panel's layer.
 */
export function usePluginOpen(): void {
  useEffect(
    () =>
      window.desktop?.service?.onChange((event) => {
        if (event.type !== 'pluginOpen') return;
        const { pluginId, target, context } = event;
        if (target.kind === 'surface') {
          void openPluginSurface(pluginId, target.surface, context ?? {}, target.surface).catch(
            (error: unknown) => showErrorToast(error),
          );
          return;
        }
        const view = { pluginId, view: target.view, ...(context === undefined ? {} : { context }) };
        openPluginView(view, target.view);
        void showPanel();
      }),
    [],
  );
}
