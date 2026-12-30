import {
  isLegacyAppId,
  isStandaloneSurfaceType,
  type PluginOpenContext,
  type TelemetryPanelEntry,
} from '@atd/agent-contracts';
import i18n from '../../../i18n';
import { showPanel } from '../../agent/use-panel-window';
import { appsBridge } from '../../apps/use-apps';
import { openOverlaySurface } from '../host-view/plugin-view-store';
import { fetchSurfaceDescription } from './use-surface-description';

/**
 * Opens a plugin's surface where its type shows (C36): an `overlay` in the panel overlay, which
 * shows the panel, and a `window` or `panel` in a native window of its own (`pluginSurface.open`),
 * which brings an open one forward. Only an overlay receives `context`: the shell has no way to
 * hand it to a standalone page, which asks its own runtime through `api` instead. `title` stands
 * in for an overlay without a title of its own. Rejects with the reason when the surface cannot
 * open: its plugin is off, its type opens nowhere, or the shell refused.
 */
export async function openPluginSurface(
  pluginId: string,
  surface: string,
  context: PluginOpenContext,
  title: string,
  entry?: TelemetryPanelEntry,
): Promise<void> {
  // An app's plugin (its id is the app's) opens its one window on the app's own path (C38 §2).
  if (isLegacyAppId(pluginId)) return appsBridge().open(pluginId);
  const description = await fetchSurfaceDescription(pluginId, surface);
  if (description.state === 'unavailable')
    throw new Error(
      i18n.t('plugins:surface.failure.unavailable', { plugin: description.pluginName }),
    );
  if (description.type === 'overlay') {
    openOverlaySurface({ pluginId, surface, context }, description.title ?? title);
    await showPanel(entry);
    return;
  }
  if (!isStandaloneSurfaceType(description.type))
    throw new Error(i18n.t('plugins:surface.notOpenable'));
  const opener = window.desktop?.pluginSurfaces;
  if (!opener) throw new Error(i18n.t('panel:errors.openDesktopApp'));
  await opener.open({ pluginId, surface });
}
