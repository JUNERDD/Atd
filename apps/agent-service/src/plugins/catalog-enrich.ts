import {
  MarketplaceCatalogResponseSchema,
  parse,
  type MarketplaceCatalogEntry,
  type MarketplaceCatalogResponse,
  type MarketplaceConnectionState,
  type McpServerStatusRow,
} from '@atd/agent-contracts';
import type { McpAuthority } from '../mcp/authority.js';
import type { PluginView } from './host.js';

export type RawCatalogPlugin = Omit<
  MarketplaceCatalogEntry,
  'installed' | 'enabled' | 'needsConfig' | 'mcpServerIds' | 'connectionState'
>;

export interface RawCatalogSnapshot {
  generatedAt: string;
  stale: boolean;
  offline?: boolean;
  plugins: RawCatalogPlugin[];
}

export function deriveMarketplaceConnectionState(input: {
  installed: boolean;
  enabled: boolean;
  needsConfig: boolean;
  enabledServerIds: readonly string[];
  allServerIds: readonly string[];
  mcpRows: ReadonlyMap<string, McpServerStatusRow>;
}): MarketplaceConnectionState {
  if (!input.installed) return 'none';
  if (!input.enabled) return input.allServerIds.length === 0 ? 'none' : 'disconnected';
  if (input.needsConfig) return 'needs_config';
  if (input.allServerIds.length === 0) return 'none';
  if (input.enabledServerIds.length === 0) return 'disconnected';
  const rows = input.enabledServerIds
    .map((id) => input.mcpRows.get(id))
    .filter((row): row is McpServerStatusRow => row !== undefined);
  if (rows.length === 0) return 'disconnected';
  if (
    rows.some(
      (row) =>
        row.state === 'approval_required' ||
        row.approval === 'required' ||
        row.approval === 'changed',
    )
  ) {
    return 'needs_approval';
  }
  if (rows.some((row) => row.state === 'auth_required')) return 'auth_required';
  if (rows.some((row) => row.state === 'error')) return 'error';
  if (rows.some((row) => row.state === 'connecting')) return 'connecting';
  if (rows.every((row) => row.state === 'ready')) return 'ready';
  return 'disconnected';
}

/** Merges live `PluginView` and active `McpAuthority` state onto raw marketplace catalog entries. */
export async function enrichMarketplaceCatalog(
  snapshot: RawCatalogSnapshot,
  view: PluginView,
  mcp: () => Promise<McpAuthority>,
): Promise<MarketplaceCatalogResponse> {
  const resolvedById = new Map(
    view.catalog.plugins
      .filter((plugin) => plugin.origin === 'installed')
      .map((plugin) => [plugin.id, plugin]),
  );
  const mcpItemsByPlugin = new Map<string, { name: string; enabled: boolean }[]>();
  for (const item of view.catalog.items) {
    if (item.kind !== 'mcp') continue;
    const list = mcpItemsByPlugin.get(item.pluginId) ?? [];
    list.push({ name: item.name, enabled: item.enabled });
    mcpItemsByPlugin.set(item.pluginId, list);
  }
  const hasEnabledMcp = snapshot.plugins.some((entry) => {
    const resolved = resolvedById.get(entry.id);
    const items = mcpItemsByPlugin.get(entry.id) ?? [];
    return Boolean(resolved?.enabled && items.some((item) => item.enabled));
  });
  const mcpRows = new Map<string, McpServerStatusRow>();
  if (hasEnabledMcp) {
    const authority = await mcp();
    const status = await authority.launches.status(authority.snapshot());
    for (const row of status.servers) mcpRows.set(row.serverId, row);
  }
  const plugins: MarketplaceCatalogEntry[] = snapshot.plugins.map((entry) => {
    const resolved = resolvedById.get(entry.id);
    const mcpItems = mcpItemsByPlugin.get(entry.id) ?? [];
    const mcpServerIds = mcpItems.map((item) => item.name);
    const enabledServerIds = mcpItems.filter((item) => item.enabled).map((item) => item.name);
    const installed = resolved !== undefined;
    const enabled = resolved?.enabled ?? false;
    const needsConfig = resolved?.needsConfig ?? false;
    return {
      ...entry,
      installed,
      enabled,
      needsConfig,
      mcpServerIds,
      connectionState: deriveMarketplaceConnectionState({
        installed,
        enabled,
        needsConfig,
        enabledServerIds,
        allServerIds: mcpServerIds,
        mcpRows,
      }),
    };
  });
  return parse(MarketplaceCatalogResponseSchema, {
    version: 1,
    generatedAt: snapshot.generatedAt,
    stale: snapshot.stale,
    ...(snapshot.offline ? { offline: true } : {}),
    plugins,
  });
}
