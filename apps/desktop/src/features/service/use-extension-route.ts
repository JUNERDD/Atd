import { useCallback } from 'react';
import type { AppSummary, MarketplaceCatalogEntry } from '@atd/agent-contracts';
import { useSettingsPageHistory } from '../settings/use-settings-page-history';
import type { Extensions } from './use-extensions';

/** Item kinds with their own details page here; commands and memory open their own sections. */
export type ExtensionItemKind = 'skill' | 'agent' | 'mcp';

/** Optional entry intent for a plugin's page: jump to config or open the re-review sheet. */
export type PluginPageFocus = 'config' | 'review';

/**
 * One page of the Extensions section. `list` is the plugin overview; `install` fetches and
 * installs a bundle (`updateOf` previews an installed plugin's update instead, `previewId` shows a
 * preview made outside the app such as `atd plugin push`, and `installSlug` fetches a catalog
 * plugin from an `atd://plugins/<slug>` link); `create` adds a Personal subagent or MCP server
 * with its form; `plugin` is one plugin's page (`focus` opens its configuration or review sheet);
 * `item` is one skill, subagent or MCP server of a plugin; `app` is one user app's page (the Apps
 * filter's details, which an unmigrated app has in place of a plugin page).
 */
export type ExtensionRoute =
  | { level: 'list' }
  | {
      level: 'install';
      updateOf?: string;
      previewId?: string;
      installSlug?: string;
      nonce?: number;
    }
  | { level: 'create'; kind: 'agent' | 'mcp' }
  | { level: 'plugin'; pluginId: string; focus?: PluginPageFocus; nonce?: number }
  | { level: 'item'; pluginId: string; kind: ExtensionItemKind; name: string }
  | { level: 'app'; appId: string };

const LIST: ExtensionRoute = { level: 'list' };

/**
 * Whether a route's plugin, item or app is still there, for Forward. A catalog that has not loaded
 * (null or, like the item pages read it, empty) cannot tell, so it counts as there.
 */
function routeAvailable(
  route: ExtensionRoute,
  extensions: Extensions,
  apps: readonly Pick<AppSummary, 'id'>[] | null,
  catalogPlugins: readonly Pick<MarketplaceCatalogEntry, 'id'>[] | null,
): boolean {
  if (route.level === 'app') return !apps || apps.some((app) => app.id === route.appId);
  const plugins = extensions.plugins.plugins;
  if (route.level === 'plugin') {
    if (!plugins || plugins.some((plugin) => plugin.id === route.pluginId)) return true;
    return !catalogPlugins || catalogPlugins.some((entry) => entry.id === route.pluginId);
  }
  const pluginId =
    route.level === 'install'
      ? route.updateOf
      : route.level === 'item'
        ? route.pluginId
        : undefined;
  if (pluginId !== undefined && plugins && !plugins.some((plugin) => plugin.id === pluginId))
    return false;
  if (route.level !== 'item') return true;
  const names =
    route.kind === 'skill'
      ? extensions.skills.skills?.skills.map((row) => row.name)
      : route.kind === 'agent'
        ? extensions.agents.agents?.agents.map((row) => row.name)
        : extensions.mcp.mcp?.servers.map((row) => row.serverId);
  return !names?.length || names.includes(route.name);
}

/**
 * The Extensions section's page history (`useSettingsPageHistory`) over the list. A search hit
 * enters at its item with the item's plugin page behind it, so Back lands on that plugin.
 */
export function useExtensionRoute(
  extensions: Extensions,
  apps: readonly Pick<AppSummary, 'id'>[] | null,
  catalogPlugins: readonly Pick<MarketplaceCatalogEntry, 'id'>[] | null,
) {
  // The list, plugin, item, app and install pages replace one another rather than nest.
  const { route, open, back, leave, replace, discard, reset } = useSettingsPageHistory(
    LIST,
    (next) => routeAvailable(next, extensions, apps, catalogPlugins),
    { exclusivePages: true },
  );
  /** Opens an item from the list (a search hit) with its plugin page behind it. */
  const openItem = useCallback(
    (item: { pluginId: string; kind: ExtensionItemKind; name: string }) =>
      reset({ level: 'plugin', pluginId: item.pluginId }, { level: 'item', ...item }),
    [reset],
  );
  return { route, open, back, leave, replace, discard, reset, openItem };
}
