import type { ReactNode } from 'react';
import { BookOpen, Bot, Command, Plug, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { ExtensionGroup } from './extension-group';
import type { ExtensionAgentRow } from './extension-rows';
import { PluginItemGroups, type PluginGroupKind } from './plugin-item-groups';
import { PluginListNoMatches } from './plugin-list-states';
import type { ExtensionBusyTarget } from './use-extension-mutations';
import { KIND_ROWS, type ExtensionItemMatches } from './use-extension-matches';
import type { ExtensionItemKind } from './use-extension-route';
import type { PluginItemActions } from './use-plugin-item-actions';
import { usePluginLabels } from './use-plugin-labels';

const KIND_ICONS: Record<PluginGroupKind, ReactNode> = {
  skill: <BookOpen />,
  command: <Command />,
  agent: <Bot />,
  mcp: <Plug />,
};

const NO_ITEMS: ExtensionItemMatches = { commands: [], skills: [], agents: [], mcp: [] };

/**
 * One kind's tab of the Extensions list: that kind's items from every plugin, as the rows search
 * lists them (`PluginItemGroups`), under each plugin's name in list order, so a skill or an MCP
 * server is managed without opening its plugin. `items` are already filtered by the search, which
 * here matches the items alone. Until `loaded` (the plugins and the catalog have loaded, and the
 * filter tabs show) it shows placeholder rows; without items it says so and offers to make one in
 * Personal, and a search that matched nothing offers Clear search.
 */
export function PluginListKindList({
  kind,
  plugins,
  items,
  loaded,
  query,
  agentRows,
  connected,
  busy,
  mcpBusyId,
  mcpIssues,
  actions,
  onOpenItem,
  onCreate,
  onClearSearch,
}: {
  kind: PluginGroupKind;
  plugins: readonly PluginSummary[];
  items: ExtensionItemMatches;
  /** The plugins and this kind's catalog have answered, and the filter tabs show. */
  loaded: boolean;
  query: string;
  agentRows: readonly ExtensionAgentRow[];
  connected: boolean;
  busy: ExtensionBusyTarget | null;
  mcpBusyId: string | null;
  mcpIssues: Readonly<Record<string, string>>;
  actions: PluginItemActions;
  onOpenItem: (pluginId: string, kind: ExtensionItemKind, name: string) => void;
  onCreate: (kind: PluginGroupKind) => void;
  onClearSearch: () => void;
}) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  const key = KIND_ROWS[kind];
  const groups = plugins.flatMap((plugin) => {
    const rows = items[key].filter((item) => item.row.pluginId === plugin.id);
    return rows.length ? [{ plugin, items: { ...NO_ITEMS, [key]: rows } }] : [];
  });
  if (loaded && groups.length)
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
  if (loaded && query.trim()) return <PluginListNoMatches query={query} onClear={onClearSearch} />;
  return (
    <ExtensionGroup
      title={t(`extensions.plugins.kinds.${kind}`)}
      showTitle={false}
      loading={!loaded}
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
