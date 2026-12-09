import { useQuery, type QueryKey, type UseQueryResult } from '@tanstack/react-query';
import type {
  MarketplaceCatalogEntry,
  MarketplaceCatalogResponse,
  PluginSummary,
} from '@atd/agent-contracts';
import type { ServiceBridge } from '../../client/service/ipc';
import { queryClient } from '../../lib/query-client';
import {
  asMcpRow,
  type ExtensionAgentRow,
  type ExtensionMcpRow,
  type ExtensionSkillRow,
} from '../service/extension-rows';
import { MARKETPLACE_CATALOG_KEY } from '../service/use-marketplace-catalog';
import {
  readAgents,
  readPlugins,
  readSkills,
  serviceListKeys,
  serviceListQuery,
  useServiceStatus,
} from '../service/use-service';

/**
 * A service-backed list as a quick-panel view sees it. Only rows are shown: a list that is still
 * loading only keeps the panel from reporting no match, and one that is unavailable (no desktop
 * bridge, a disconnected service with its own banner, a failed load) is simply left out.
 */
export type ServiceListView<T> =
  | { status: 'ready'; rows: T[] }
  | { status: 'loading' }
  | { status: 'unavailable' };

/**
 * Installed, non-app plugins that contribute run-facing capabilities (MCP servers, skills,
 * runtime tools, subagents, instructions, or rules). Pure appearance or UI-only plugins stay out.
 */
export function isReferablePlugin(plugin: PluginSummary): boolean {
  if (plugin.origin !== 'installed' || plugin.app !== undefined) return false;
  const { counts } = plugin;
  return (
    counts.mcp > 0 ||
    counts.skill > 0 ||
    counts.tool > 0 ||
    counts.agent > 0 ||
    counts.instruction > 0 ||
    counts.rule > 0
  );
}

export const readQuietMcp = (bridge: ServiceBridge) =>
  bridge.mcpStatus().then((result) => result.servers.flatMap((row) => asMcpRow(row) ?? []));

export const readPluginCatalog = (bridge: ServiceBridge) =>
  bridge.pluginCatalog().then((result) => result.plugins);

/** Cache key of one quiet quick-panel list under its shared service-list prefix. */
export const quietListKey = (key: QueryKey): QueryKey => [...key, 'quiet'];

/** Query options shared by `useServiceLists` and composer-focus warming. */
export function quietListQuery<T>(
  key: QueryKey,
  read: (bridge: ServiceBridge) => Promise<T[]>,
  enabled: boolean,
) {
  return {
    ...serviceListQuery(quietListKey(key), read, enabled),
    staleTime: Infinity,
    meta: { errorToast: false as const },
  };
}

/**
 * Quiet catalog query for enriching installed extensions in `@`. Reuses the full marketplace cache
 * when another surface already fetched it so `@` never downloads or validates the 280 KB catalog
 * twice.
 */
export function pluginCatalogQuietQuery(enabled: boolean) {
  return {
    ...quietListQuery(MARKETPLACE_CATALOG_KEY, readPluginCatalog, enabled),
    initialData: () =>
      queryClient.getQueryData<MarketplaceCatalogResponse>(MARKETPLACE_CATALOG_KEY)?.plugins,
  };
}

/**
 * One list the first time its group is wanted while the service is connected, under its own key
 * beside the Extensions section's (quiet: a failure never toasts, and the list just leaves its
 * group out). A failure reads again on the next opening; the bridge cache reloads the list after
 * a reconnect, which may reach another service, and after another client changed the extensions.
 */
function useQuietList<T>(
  key: QueryKey,
  read: (bridge: ServiceBridge) => Promise<T[]>,
  wanted: boolean,
  connected: boolean,
) {
  return useQuery(quietListQuery(key, read, connected && wanted), queryClient);
}

/**
 * Quiet counterparts of the Extensions lists for the quick panel (plan 1.10): nothing loads until
 * a group opens, and failures never toast. Without the desktop bridge (tests) every list reports
 * itself unavailable.
 */
export function useServiceLists(wanted: {
  skills: boolean;
  agents: boolean;
  mcp: boolean;
  plugins?: boolean;
}): {
  skills: ServiceListView<ExtensionSkillRow>;
  agents: ServiceListView<ExtensionAgentRow>;
  mcp: ServiceListView<ExtensionMcpRow>;
  plugins: ServiceListView<PluginSummary>;
  catalog: ServiceListView<MarketplaceCatalogEntry>;
} {
  const { status, loading } = useServiceStatus();
  const connected = status?.state === 'connected';
  const settling = loading || status?.state === 'connecting' || status?.state === 'reconnecting';
  const wantPlugins = Boolean(wanted.plugins);
  const skills = useQuietList(serviceListKeys.skills, readSkills, wanted.skills, connected);
  const agents = useQuietList(serviceListKeys.agents, readAgents, wanted.agents, connected);
  const mcp = useQuietList(serviceListKeys.mcp, readQuietMcp, wanted.mcp, connected);
  const plugins = useQuietList(serviceListKeys.plugins, readPlugins, wantPlugins, connected);
  const wantCatalog = Boolean(wantPlugins && plugins.data?.some(isReferablePlugin));
  const catalog = useQuery(pluginCatalogQuietQuery(connected && wantCatalog), queryClient);
  function view<T>(list: UseQueryResult<T[]>): ServiceListView<T> {
    if (!window.desktop?.service) return { status: 'unavailable' };
    if (connected) {
      if (list.data) return { status: 'ready', rows: list.data };
      return list.isError ? { status: 'unavailable' } : { status: 'loading' };
    }
    return settling ? { status: 'loading' } : { status: 'unavailable' };
  }
  return {
    skills: view(skills),
    agents: view(agents),
    mcp: view(mcp),
    plugins: view(plugins),
    catalog: view(catalog),
  };
}
