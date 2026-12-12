import type {
  MarketplaceCatalogEntry,
  MarketplaceCategory,
  PluginSummary,
} from '@atd/agent-contracts';
import type { ExtensionMcpRow } from './extension-rows';
import type { PluginGroupKind } from './plugin-item-groups';
import type { PluginListApp } from './plugin-list-app-labels';
import { pluginIncompatible, pluginNeedsReview } from './plugin-rows';
import { mcpNeedsApproval } from './use-mcp-state-label';

export type ExtensionBrowseMode = 'explore' | 'installed';

export type ExploreShelfFilter = 'all' | MarketplaceCategory;

export type InstalledKindFilter = 'all' | 'plugins' | 'apps' | 'workspace' | PluginGroupKind;

export type InstalledStatusFilter = 'all' | 'attention' | 'enabled' | 'disabled' | 'updates';

export type InstalledGroupBy = 'status' | 'category' | 'source';

export interface ExploreFilterState {
  shelf: ExploreShelfFilter;
  hideInstalled: boolean;
}

export interface InstalledFilterState {
  kind: InstalledKindFilter;
  status: InstalledStatusFilter;
  groupBy: InstalledGroupBy;
  disabledCollapsed: Record<'plugin' | 'app', boolean>;
}

export type ExtensionAttentionCode =
  | 'incompatible'
  | 'unmigrated'
  | 'review'
  | 'config'
  | 'auth'
  | 'approval';

export interface ExtensionAttention {
  code: ExtensionAttentionCode;
  serverId?: string | undefined;
}

export interface InstalledStatusCounts {
  attention: number;
  updates: number;
}

export const DEFAULT_EXPLORE_FILTER: ExploreFilterState = {
  shelf: 'all',
  hideInstalled: false,
};

export const DEFAULT_INSTALLED_FILTER: InstalledFilterState = {
  kind: 'all',
  status: 'all',
  groupBy: 'status',
  disabledCollapsed: { plugin: true, app: true },
};

/** Indexes official catalog entries by slug for O(1) enrichment lookups. */
export function buildCatalogMap(
  entries: readonly MarketplaceCatalogEntry[],
): Map<string, MarketplaceCatalogEntry> {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

/**
 * Resolves the matching official catalog entry for an installed non-app plugin, if any. Plugins
 * with an explicit non-catalog source (`local`, `git`, `npm`, `agent`) never match the catalog
 * even if their manifest id collides with an official catalog slug.
 */
export function resolveCatalogEntryForPlugin(
  plugin: Pick<PluginSummary, 'id' | 'origin' | 'source' | 'app'>,
  catalogById: ReadonlyMap<string, MarketplaceCatalogEntry>,
): MarketplaceCatalogEntry | undefined {
  if (plugin.origin !== 'installed' || plugin.app) return undefined;
  if (plugin.source !== undefined) {
    if (plugin.source.kind !== 'catalog') return undefined;
    return catalogById.get(plugin.source.id) ?? catalogById.get(plugin.id);
  }
  return catalogById.get(plugin.id);
}

/**
 * Returns the newer catalog version when an installed updatable non-app catalog plugin differs
 * from the catalog's published version. Does not treat `plugin.updatable` alone as an available
 * update, since the service sets it for every fetchable non-agent plugin regardless of version.
 */
export function resolvePluginUpdateVersion(
  plugin: Pick<PluginSummary, 'version' | 'origin' | 'app'> &
    Partial<Pick<PluginSummary, 'source' | 'updatable'>>,
  catalogEntry: MarketplaceCatalogEntry | undefined,
): string | null {
  if (
    plugin.origin !== 'installed' ||
    plugin.app ||
    !plugin.version ||
    plugin.updatable === false ||
    (plugin.source !== undefined && plugin.source.kind !== 'catalog') ||
    catalogEntry === undefined ||
    catalogEntry.version === plugin.version
  ) {
    return null;
  }
  return catalogEntry.version;
}

/** Resolves the single highest-priority actionable attention state for a plugin, or null. */
export function resolvePluginAttention(
  plugin: PluginSummary,
  catalogEntry: MarketplaceCatalogEntry | undefined,
  mcpRows: readonly ExtensionMcpRow[],
): ExtensionAttention | null {
  if (pluginIncompatible(plugin)) return { code: 'incompatible' };
  if (!plugin.enabled) return null;
  if (pluginNeedsReview(plugin)) return { code: 'review' };
  if (plugin.needsConfig || catalogEntry?.connectionState === 'needs_config') {
    return { code: 'config' };
  }
  const enabledMcpRows = mcpRows.filter((row) => row.pluginId === plugin.id && !row.disabled);
  const approvalRow = enabledMcpRows.find(
    (row) => mcpNeedsApproval(row.approval) || row.state === 'approval_required',
  );
  if (approvalRow || catalogEntry?.connectionState === 'needs_approval') {
    const serverId = approvalRow?.serverId ?? catalogEntry?.mcpServerIds[0];
    return serverId ? { code: 'approval', serverId } : { code: 'approval' };
  }
  const authRow = enabledMcpRows.find((row) => row.state === 'auth_required');
  if (authRow || catalogEntry?.connectionState === 'auth_required') {
    const serverId = authRow?.serverId ?? catalogEntry?.mcpServerIds[0];
    return serverId ? { code: 'auth', serverId } : { code: 'auth' };
  }
  return null;
}

/** Resolves actionable attention for a user app (unmigrated apps always surface first). */
export function resolveAppAttention(
  app: PluginListApp,
  plugin: PluginSummary | null,
  mcpRows: readonly ExtensionMcpRow[],
): ExtensionAttention | null {
  if (!app.migrated) return { code: 'unmigrated' };
  return plugin ? resolvePluginAttention(plugin, undefined, mcpRows) : null;
}

/** Counts non-default filter selections active in Explore mode. */
export function countExploreActiveFilters(filter: ExploreFilterState): number {
  return (filter.shelf !== 'all' ? 1 : 0) + (filter.hideInstalled ? 1 : 0);
}

/** Counts non-default filter selections currently applicable in Installed mode. */
export function countInstalledActiveFilters(filter: InstalledFilterState): number {
  let count = 0;
  if (filter.kind !== 'all') count += 1;
  if (filter.kind !== 'workspace' && filter.status !== 'all') count += 1;
  if (
    (filter.kind === 'all' || filter.kind === 'plugins') &&
    filter.status === 'all' &&
    filter.groupBy !== 'status'
  ) {
    count += 1;
  }
  return count;
}

function mergeAppsWithPlugins(
  apps: readonly PluginListApp[],
  plugins: readonly PluginSummary[],
  pluginById: ReadonlyMap<string, PluginSummary>,
): Array<{ app: PluginListApp; plugin: PluginSummary | null }> {
  const seen = new Set<string>();
  const entries: Array<{ app: PluginListApp; plugin: PluginSummary | null }> = [];
  for (const app of apps) {
    seen.add(app.id);
    entries.push({ app, plugin: pluginById.get(app.id) ?? null });
  }
  for (const plugin of plugins) {
    if (!plugin.app || seen.has(plugin.id)) continue;
    seen.add(plugin.id);
    entries.push({
      app: {
        id: plugin.id,
        name: plugin.displayName || plugin.name,
        description: plugin.description,
        version: plugin.app.version,
        revision: null,
        migrated: true,
        waiting: false,
      },
      plugin,
    });
  }
  return entries;
}

/**
 * Counts items needing attention and items with available updates within the active Installed kind
 * scope, powering the Filter popover's status option counts and the Installed tab's amber dot.
 */
export function computeInstalledStatusCounts(input: {
  kind: InstalledKindFilter;
  plugins: readonly PluginSummary[];
  apps: readonly PluginListApp[];
  catalogById: ReadonlyMap<string, MarketplaceCatalogEntry>;
  mcpRows: readonly ExtensionMcpRow[];
  skills: readonly { pluginId?: string; enabled: boolean; builtin: { status: string } | null }[];
  commands?: readonly { pluginId?: string }[];
  agents?: readonly { pluginId?: string }[];
}): InstalledStatusCounts {
  const { kind, plugins, apps, catalogById, mcpRows, skills, commands = [], agents = [] } = input;
  if (kind === 'workspace') return { attention: 0, updates: 0 };

  const pluginById = new Map(plugins.map((plugin) => [plugin.id, plugin]));
  const pluginAttention = (plugin: PluginSummary) =>
    resolvePluginAttention(plugin, resolveCatalogEntryForPlugin(plugin, catalogById), mcpRows) !==
    null;
  const pluginHasUpdate = (plugin: PluginSummary) =>
    resolvePluginUpdateVersion(plugin, resolveCatalogEntryForPlugin(plugin, catalogById)) !== null;

  if (kind === 'plugins' || kind === 'all') {
    const installedNonApps = plugins.filter(
      (plugin) => plugin.origin === 'installed' && !plugin.app,
    );
    let attention = installedNonApps.filter(pluginAttention).length;
    const updates = installedNonApps.filter(pluginHasUpdate).length;
    if (kind === 'all') {
      const mergedApps = mergeAppsWithPlugins(apps, plugins, pluginById);
      attention += mergedApps.filter(
        ({ app, plugin }) => resolveAppAttention(app, plugin, mcpRows) !== null,
      ).length;
    }
    return { attention, updates };
  }

  if (kind === 'apps') {
    const mergedApps = mergeAppsWithPlugins(apps, plugins, pluginById);
    const attention = mergedApps.filter(
      ({ app, plugin }) => resolveAppAttention(app, plugin, mcpRows) !== null,
    ).length;
    return { attention, updates: 0 };
  }

  if (kind === 'skill') {
    let attention = 0;
    let updates = 0;
    for (const skill of skills) {
      const owner = skill.pluginId ? pluginById.get(skill.pluginId) : undefined;
      if (!owner) continue;
      if (pluginAttention(owner)) attention += 1;
      if (skill.builtin?.status === 'update_available' || pluginHasUpdate(owner)) {
        updates += 1;
      }
    }
    return { attention, updates };
  }

  if (kind === 'mcp') {
    let attention = 0;
    let updates = 0;
    for (const row of mcpRows) {
      const owner = row.pluginId ? pluginById.get(row.pluginId) : undefined;
      if (!owner) continue;
      const pluginActive = !owner.toggleable || owner.enabled;
      const rowNeedsAction =
        pluginActive &&
        !row.disabled &&
        (mcpNeedsApproval(row.approval) ||
          row.state === 'approval_required' ||
          row.state === 'auth_required');
      if (rowNeedsAction || pluginAttention(owner)) attention += 1;
      if (pluginHasUpdate(owner)) updates += 1;
    }
    return { attention, updates };
  }

  const rows = kind === 'command' ? commands : agents;
  let attention = 0;
  let updates = 0;
  for (const row of rows) {
    const owner = row.pluginId ? pluginById.get(row.pluginId) : undefined;
    if (!owner) continue;
    if (pluginAttention(owner)) attention += 1;
    if (pluginHasUpdate(owner)) updates += 1;
  }
  return { attention, updates };
}
