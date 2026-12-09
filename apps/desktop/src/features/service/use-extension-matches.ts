import { useTranslation } from 'react-i18next';
import type { AppSummary, MarketplaceCatalogEntry, PluginSummary } from '@atd/agent-contracts';
import { matchFields, type FieldsMatch } from '@atd/ui/lib/fuzzy-match';
import type { ExtensionCommandRow } from './extension-commands';
import {
  resolveAppAttention,
  resolveCatalogEntryForPlugin,
  resolvePluginAttention,
  resolvePluginUpdateVersion,
  type ExtensionAttention,
  type InstalledStatusFilter,
} from './extension-filter-model';
import {
  skillSourceLabelKey,
  type ExtensionAgentRow,
  type ExtensionMcpRow,
  type ExtensionSkillRow,
} from './extension-rows';
import type { PluginGroupKind } from './plugin-item-groups';
import { listedApp, usePluginAppLabels, type PluginListApp } from './plugin-list-app-labels';
import { fetchableSource, pluginSourceText } from './plugin-rows';
import { mcpNeedsApproval, useMcpApprovalLabel, useMcpStateLabel } from './use-mcp-state-label';
import { usePluginLabels } from './use-plugin-labels';

/** One catalog row as listed: its description line and where the search marked it. */
export interface ExtensionMatch<Row, Field extends string> {
  row: Row;
  description: string;
  match: FieldsMatch<Field> | null;
}

export type SkillMatch = ExtensionMatch<ExtensionSkillRow, 'name' | 'description'>;
export type AgentMatch = ExtensionMatch<ExtensionAgentRow, 'name' | 'description'>;
export type McpMatch = ExtensionMatch<ExtensionMcpRow, 'serverId' | 'description'>;
export type CommandMatch = ExtensionMatch<ExtensionCommandRow, 'name' | 'description'>;

/** A plugin's contributions of each kind, as rows with their description lines. */
export interface ExtensionItemMatches {
  commands: CommandMatch[];
  skills: SkillMatch[];
  agents: AgentMatch[];
  mcp: McpMatch[];
}

/** One search result group: a plugin and what of it matched. */
export interface PluginMatches extends ExtensionItemMatches {
  plugin: PluginSummary;
  /** Where the search marked the plugin's own row; null when only its items matched. */
  match: FieldsMatch<'name' | 'description'> | null;
}

export type ExtensionCatalogs = {
  commands: readonly ExtensionCommandRow[];
  skills: readonly ExtensionSkillRow[];
  agents: readonly ExtensionAgentRow[];
  mcp: readonly ExtensionMcpRow[];
};

/** Unified installed plugin or user app entry rendered by the calm Installed operations list. */
export type InstalledOpsEntry =
  | {
      kind: 'plugin';
      id: string;
      plugin: PluginSummary;
      catalogEntry: MarketplaceCatalogEntry | undefined;
      enabled: boolean;
      attention: ExtensionAttention | null;
      availableUpdateVersion: string | null;
      match: FieldsMatch<'name' | 'description'> | null;
    }
  | {
      kind: 'app';
      id: string;
      app: PluginListApp;
      plugin: PluginSummary | null;
      enabled: boolean;
      attention: ExtensionAttention | null;
      availableUpdateVersion: null;
      match: FieldsMatch<'name' | 'description'> | null;
    };

/** Host plugin paired with its optional search highlight match. */
export interface MatchedHostEntry {
  host: PluginSummary;
  match: FieldsMatch<'name' | 'description'> | null;
}

/** The catalog, and the matches, each kind's rows are in. */
export const KIND_ROWS = {
  skill: 'skills',
  command: 'commands',
  agent: 'agents',
  mcp: 'mcp',
} as const satisfies Record<PluginGroupKind, keyof ExtensionItemMatches>;

/**
 * Matches a plugin against localized display copy, raw manifest metadata, plugin id, alternate
 * catalog locale strings, and source location, returning highlight ranges for the displayed name
 * and description.
 */
export function matchPluginSummary(
  query: string,
  plugin: PluginSummary,
  displayName: string,
  displayDescription: string,
  catalogEntry?: MarketplaceCatalogEntry,
): FieldsMatch<'name' | 'description'> | null {
  const fetchable = plugin.source ? fetchableSource(plugin.source) : null;
  const sourceText = fetchable ? pluginSourceText(fetchable) : undefined;
  const hit = matchFields(query, {
    name: displayName,
    description: displayDescription || undefined,
    id: plugin.id !== displayName ? plugin.id : undefined,
    rawName: plugin.name !== displayName && plugin.name !== plugin.id ? plugin.name : undefined,
    rawDisplayName:
      plugin.displayName && plugin.displayName !== displayName ? plugin.displayName : undefined,
    rawDescription:
      plugin.description && plugin.description !== displayDescription
        ? plugin.description
        : undefined,
    catalogEnTitle:
      catalogEntry && catalogEntry.title.en !== displayName ? catalogEntry.title.en : undefined,
    catalogZhTitle:
      catalogEntry && catalogEntry.title.zh !== displayName ? catalogEntry.title.zh : undefined,
    catalogEnTagline:
      catalogEntry && catalogEntry.tagline.en !== displayDescription
        ? catalogEntry.tagline.en
        : undefined,
    catalogZhTagline:
      catalogEntry && catalogEntry.tagline.zh !== displayDescription
        ? catalogEntry.tagline.zh
        : undefined,
    source: sourceText,
  });
  return hit
    ? { score: hit.score, ranges: { name: hit.ranges.name, description: hit.ranges.description } }
    : null;
}

/** Whether a unified installed entry passes the selected Installed status filter. */
export function matchesInstalledStatus(
  entry: InstalledOpsEntry,
  status: InstalledStatusFilter,
): boolean {
  switch (status) {
    case 'all':
      return true;
    case 'attention':
      return entry.attention !== null;
    case 'enabled':
      return entry.enabled;
    case 'disabled':
      return !entry.enabled;
    case 'updates':
      return entry.availableUpdateVersion !== null;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/**
 * Builds the unified Installed view entries: non-app installed plugins, deduplicated user apps
 * (merging `/v1/apps` with migrated app plugins), and matching host plugins.
 */
export function useInstalledOpsEntries(
  query: string,
  plugins: readonly PluginSummary[],
  listedApps: readonly AppSummary[] | null,
  catalogById: ReadonlyMap<string, MarketplaceCatalogEntry>,
  mcpRows: readonly ExtensionMcpRow[],
): {
  installedPlugins: InstalledOpsEntry[];
  appEntries: InstalledOpsEntry[];
  matchedHosts: MatchedHostEntry[];
} {
  const labels = usePluginLabels();
  const appLabels = usePluginAppLabels();
  const searching = Boolean(query.trim());
  const pluginById = new Map(plugins.map((plugin) => [plugin.id, plugin]));

  const installedPlugins: InstalledOpsEntry[] = plugins
    .filter((plugin) => plugin.origin === 'installed' && !plugin.app)
    .map((plugin) => {
      const catalogEntry = resolveCatalogEntryForPlugin(plugin, catalogById);
      const match = searching
        ? matchPluginSummary(
            query,
            plugin,
            labels.name(plugin),
            labels.description(plugin),
            catalogEntry,
          )
        : null;
      return {
        kind: 'plugin',
        id: plugin.id,
        plugin,
        catalogEntry,
        enabled: plugin.enabled,
        attention: resolvePluginAttention(plugin, catalogEntry, mcpRows),
        availableUpdateVersion: resolvePluginUpdateVersion(plugin, catalogEntry),
        match,
      };
    });

  const seenAppIds = new Set<string>();
  const appEntries: InstalledOpsEntry[] = [];
  const pushAppEntry = (app: PluginListApp, plugin: PluginSummary | null) => {
    seenAppIds.add(app.id);
    const match = searching
      ? matchFields(query, { name: app.name, description: app.description || undefined })
      : null;
    appEntries.push({
      kind: 'app',
      id: app.id,
      app,
      plugin,
      enabled: plugin ? plugin.enabled : true,
      attention: resolveAppAttention(app, plugin, mcpRows),
      availableUpdateVersion: null,
      match,
    });
  };
  for (const raw of listedApps ?? []) {
    pushAppEntry(listedApp(raw), pluginById.get(raw.id) ?? null);
  }
  for (const plugin of plugins) {
    if (!plugin.app || seenAppIds.has(plugin.id)) continue;
    pushAppEntry(appLabels.pluginApp(plugin, plugin.app), plugin);
  }

  const matchedHosts: MatchedHostEntry[] = plugins
    .filter((plugin) => plugin.origin === 'host')
    .flatMap((host) => {
      const match = searching
        ? matchPluginSummary(query, host, labels.name(host), labels.description(host))
        : null;
      return !searching || match ? [{ host, match }] : [];
    });

  return { installedPlugins, appEntries, matchedHosts };
}

function filterRows<Row, Field extends string>(
  rows: readonly Row[],
  query: string,
  describe: (row: Row) => { description: string; fields: Record<Field, string> },
): ExtensionMatch<Row, Field>[] {
  const searching = Boolean(query.trim());
  return rows.flatMap((row) => {
    const { description, fields } = describe(row);
    const match = matchFields(query, fields);
    return match || !searching ? [{ row, description, match }] : [];
  });
}

/**
 * Builds the description line each command, skill, subagent and MCP row shows (an MCP server's
 * launch approval when it waits for one, its state and last error) and filters the
 * catalogs by one query, which matches and marks the name (or server id) and that line. An empty
 * query keeps every row, as a plugin page lists them.
 */
export function useExtensionMatches(
  query: string,
  catalogs: ExtensionCatalogs,
): ExtensionItemMatches {
  const { t } = useTranslation('settings');
  const stateLabel = useMcpStateLabel();
  const approvalLabel = useMcpApprovalLabel();
  const line = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ');
  return {
    commands: filterRows(catalogs.commands, query, (row) => ({
      description: row.description,
      fields: { name: row.name, description: row.description },
    })),
    skills: filterRows(catalogs.skills, query, (row) => {
      const sourceKey = row.system
        ? 'extensions.sourceSystem'
        : skillSourceLabelKey(row.sourceKind);
      const description =
        row.sourceKind === 'plugin'
          ? row.description
          : line([row.description, sourceKey ? t(sourceKey) : '', row.revision]);
      return { description, fields: { name: row.name, description } };
    }),
    agents: filterRows(catalogs.agents, query, (row) => {
      const description = line([
        row.description,
        row.customized ? t('extensions.customPermissions') : '',
      ]);
      return { description, fields: { name: row.name, description } };
    }),
    mcp: filterRows(catalogs.mcp, query, (row) => {
      const waiting = mcpNeedsApproval(row.approval);
      const description = line([
        waiting ? approvalLabel(row.approval) : null,
        waiting && row.state === 'approval_required' ? null : stateLabel(row.state),
        row.lastError,
      ]);
      return { description, fields: { serverId: row.serverId, description } };
    }),
  };
}

/**
 * Search over the whole Extensions section: each plugin's localized and raw metadata, and every
 * item it contributes, grouped by the plugin the service attributes the item to. A plugin shows
 * when it or any of its items matched, in list order.
 */
export function usePluginMatches(
  query: string,
  plugins: readonly PluginSummary[],
  catalogs: ExtensionCatalogs,
  catalogById?: ReadonlyMap<string, MarketplaceCatalogEntry>,
): PluginMatches[] {
  const labels = usePluginLabels();
  const items = useExtensionMatches(query, catalogs);
  return plugins.flatMap((plugin) => {
    const catalogEntry = catalogById
      ? resolveCatalogEntryForPlugin(plugin, catalogById)
      : undefined;
    const match = matchPluginSummary(
      query,
      plugin,
      labels.name(plugin),
      labels.description(plugin),
      catalogEntry,
    );
    const group: PluginMatches = {
      plugin,
      match,
      commands: items.commands.filter((item) => item.row.pluginId === plugin.id),
      skills: items.skills.filter((item) => item.row.pluginId === plugin.id),
      agents: items.agents.filter((item) => item.row.pluginId === plugin.id),
      mcp: items.mcp.filter((item) => item.row.pluginId === plugin.id),
    };
    const hits =
      group.commands.length + group.skills.length + group.agents.length + group.mcp.length;
    return match || hits ? [group] : [];
  });
}
