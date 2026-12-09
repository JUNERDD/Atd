import type { ReactNode } from 'react';
import { BookOpen, Bot, Command, Plug, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry, PluginSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { ItemsPlaceholder, LoadingPlaceholder } from '../../components/loading-placeholder';
import { LabelPlaceholder } from './extension-detail-fields';
import {
  resolveCatalogEntryForPlugin,
  resolvePluginAttention,
  resolvePluginUpdateVersion,
  type InstalledStatusFilter,
} from './extension-filter-model';
import { ExtensionGroup } from './extension-group';
import type { ExtensionAgentRow, ExtensionMcpRow } from './extension-rows';
import { PluginItemGroups, type PluginGroupKind } from './plugin-item-groups';
import { PluginListFilteredEmpty } from './plugin-list-states';
import {
  KIND_ROWS,
  type AgentMatch,
  type CommandMatch,
  type ExtensionItemMatches,
  type McpMatch,
  type SkillMatch,
} from './use-extension-matches';
import type { ExtensionBusyTarget } from './use-extension-mutations';
import type { ExtensionItemKind } from './use-extension-route';
import { mcpNeedsApproval } from './use-mcp-state-label';
import type { PluginItemActions } from './use-plugin-item-actions';
import { usePluginLabels } from './use-plugin-labels';

const KIND_ICONS: Record<PluginGroupKind, ReactNode> = {
  skill: <BookOpen />,
  command: <Command />,
  agent: <Bot />,
  mcp: <Plug />,
};

const NO_ITEMS: ExtensionItemMatches = { commands: [], skills: [], agents: [], mcp: [] };

function filterKindItems<Kind extends PluginGroupKind>(
  kind: Kind,
  plugin: PluginSummary,
  status: InstalledStatusFilter,
  catalogEntry: MarketplaceCatalogEntry | undefined,
  mcpRows: readonly ExtensionMcpRow[],
  items: ExtensionItemMatches,
): ExtensionItemMatches {
  const pluginActive = !plugin.toggleable || plugin.enabled;
  const pluginHasAttention = resolvePluginAttention(plugin, catalogEntry, mcpRows) !== null;
  const pluginHasUpdate = resolvePluginUpdateVersion(plugin, catalogEntry) !== null;

  const keepSimple = (enabled: boolean, hasUpdate: boolean) => {
    const active = pluginActive && enabled;
    switch (status) {
      case 'all':
        return true;
      case 'attention':
        return pluginHasAttention;
      case 'enabled':
        return active;
      case 'disabled':
        return !active;
      case 'updates':
        return hasUpdate;
      default: {
        const _exhaustive: never = status;
        return _exhaustive;
      }
    }
  };

  const keepMcp = (match: McpMatch) => {
    const { row } = match;
    const active = pluginActive && !row.disabled;
    const rowNeedsAction =
      active &&
      (mcpNeedsApproval(row.approval) ||
        row.state === 'approval_required' ||
        row.state === 'auth_required');
    switch (status) {
      case 'all':
        return true;
      case 'attention':
        return rowNeedsAction || pluginHasAttention;
      case 'enabled':
        return active;
      case 'disabled':
        return !active;
      case 'updates':
        return pluginHasUpdate;
      default: {
        const _exhaustive: never = status;
        return _exhaustive;
      }
    }
  };

  switch (kind) {
    case 'skill': {
      const rows = items.skills.filter(
        (item: SkillMatch) =>
          item.row.pluginId === plugin.id &&
          keepSimple(
            item.row.enabled,
            item.row.builtin?.status === 'update_available' || pluginHasUpdate,
          ),
      );
      return { ...NO_ITEMS, skills: rows };
    }
    case 'command': {
      const rows = items.commands.filter(
        (item: CommandMatch) =>
          item.row.pluginId === plugin.id && keepSimple(item.row.enabled, pluginHasUpdate),
      );
      return { ...NO_ITEMS, commands: rows };
    }
    case 'agent': {
      const rows = items.agents.filter(
        (item: AgentMatch) =>
          item.row.pluginId === plugin.id && keepSimple(item.row.enabled, pluginHasUpdate),
      );
      return { ...NO_ITEMS, agents: rows };
    }
    case 'mcp': {
      const rows = items.mcp.filter(
        (item: McpMatch) => item.row.pluginId === plugin.id && keepMcp(item),
      );
      return { ...NO_ITEMS, mcp: rows };
    }
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/**
 * Capability-expanded list for `Skills`, `Commands`, `Subagents`, or `MCP`: shows that kind's
 * items grouped by owning plugin, filterable by search query and `status`.
 */
export function PluginListKindList({
  kind,
  status,
  plugins,
  catalogById,
  mcpRows,
  items,
  loaded,
  query,
  hasActiveFilters,
  agentRows,
  connected,
  busy,
  mcpBusyId,
  mcpIssues,
  actions,
  onOpenItem,
  onCreate,
  onClearSearch,
  onResetFilters,
  onJumpToExplore,
}: {
  kind: PluginGroupKind;
  status: InstalledStatusFilter;
  plugins: readonly PluginSummary[];
  catalogById: ReadonlyMap<string, MarketplaceCatalogEntry>;
  mcpRows: readonly ExtensionMcpRow[];
  items: ExtensionItemMatches;
  loaded: boolean;
  query: string;
  hasActiveFilters: boolean;
  agentRows: readonly ExtensionAgentRow[];
  connected: boolean;
  busy: ExtensionBusyTarget | null;
  mcpBusyId: string | null;
  mcpIssues: Readonly<Record<string, string>>;
  actions: PluginItemActions;
  onOpenItem: (pluginId: string, kind: ExtensionItemKind, name: string) => void;
  onCreate: (kind: PluginGroupKind) => void;
  onClearSearch: () => void;
  onResetFilters: () => void;
  onJumpToExplore: () => void;
}) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  const key = KIND_ROWS[kind];
  const groups = plugins.flatMap((plugin) => {
    const catalogEntry = resolveCatalogEntryForPlugin(plugin, catalogById);
    const filtered = filterKindItems(kind, plugin, status, catalogEntry, mcpRows, items);
    return filtered[key].length ? [{ plugin, items: filtered }] : [];
  });

  if (loaded && groups.length) {
    return (
      <div className="settings-extension-results">
        {groups.map((group) => (
          <PluginItemGroups
            key={group.plugin.id}
            plugin={group.plugin}
            titlePrefix={labels.name(group.plugin)}
            kindInTitle={false}
            items={group.items}
            agentRows={agentRows}
            connected={connected}
            busy={busy}
            mcpBusyId={mcpBusyId}
            mcpIssues={mcpIssues}
            actions={actions}
            onOpen={(itemKind, name) => onOpenItem(group.plugin.id, itemKind, name)}
          />
        ))}
      </div>
    );
  }

  if (loaded && (query.trim() || status !== 'all')) {
    return (
      <PluginListFilteredEmpty
        query={query}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={onResetFilters}
        onClearSearch={onClearSearch}
        onJumpToExplore={onJumpToExplore}
      />
    );
  }

  if (!loaded) {
    return (
      <LoadingPlaceholder label={t('extensions.listLoading')}>
        <div className="settings-extension-results">
          <div className="settings-extension-group">
            <LabelPlaceholder width="long" />
            <ItemsPlaceholder size="xs" media="tile" trailing="switch-more" />
          </div>
        </div>
      </LoadingPlaceholder>
    );
  }

  return (
    <ExtensionGroup
      title={t(`extensions.plugins.kinds.${kind}`)}
      showTitle={false}
      loading={false}
      hasRows={false}
      empty={t(`extensions.plugins.kindEmpty.${kind}.title`)}
      emptyDescription={t('extensions.plugins.kindEmptyDescription')}
      emptyIcon={KIND_ICONS[kind]}
      emptyAction={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!connected || busy !== null}
          onClick={() => onCreate(kind)}
        >
          <Plus data-icon="inline-start" />
          {t(`extensions.plugins.kindEmpty.${kind}.action`)}
        </Button>
      }
    />
  );
}
