import type { HomeEmptyCandidate } from '@atd/agent-contracts';
import { localize, type InstalledPlugin } from '@atd/plugin-kit';
import type { PluginHost, PluginView } from '../host.js';
import { componentsOfKind } from '../kind-components.js';
import { componentIcon } from './icons.js';

/**
 * The `homeEmpty` slot's candidates (C37): the views an effective plugin declares with `home` and
 * its `homeEmpty` surfaces, each switched on, with text in `language`. A view brings its icon; a
 * surface has none, so the host shows the plugin's initial badge. Sorted by plugin name, then
 * title, so the Interface layout page lists them in a stable order.
 */
export async function homeEmptyCandidates(
  host: PluginHost,
  view: PluginView,
  language: string,
): Promise<HomeEmptyCandidate[]> {
  const fields = (plugin: InstalledPlugin, title: string | undefined) => {
    const pluginName = (plugin.plugin.manifest.displayName || plugin.id).slice(0, 256);
    const text = title === undefined ? '' : localize(plugin.plugin.atd?.locales, title, language);
    return { pluginId: plugin.id, pluginName, title: (text || pluginName).slice(0, 256) };
  };
  const views = componentsOfKind(view, 'view').filter(
    ({ component, item }) => item.enabled && component.home === true,
  );
  const candidates: HomeEmptyCandidate[] = await Promise.all(
    views.map(async ({ plugin, component }) => {
      const { icon } = await componentIcon(host, plugin, component);
      return {
        kind: 'view' as const,
        ...fields(plugin, component.title),
        ...(icon === undefined ? {} : { icon }),
        view: component.name,
      };
    }),
  );
  for (const { plugin, component, item } of componentsOfKind(view, 'surface')) {
    if (!item.enabled || component.type !== 'homeEmpty') continue;
    candidates.push({
      kind: 'surface',
      ...fields(plugin, component.title),
      surface: component.name,
    });
  }
  return candidates.sort(
    (a, b) => a.pluginName.localeCompare(b.pluginName) || a.title.localeCompare(b.title),
  );
}
