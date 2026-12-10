import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry, PluginSummary } from '@atd/agent-contracts';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { showToast } from '../../components/toast-store';
import { queryClient } from '../../lib/query-client';
import type { PersonalCreateKind } from './extension-add-menu';
import {
  buildCatalogMap,
  countInstalledActiveFilters,
  type InstalledFilterState,
} from './extension-filter-model';
import { ExtensionOpsSections, ExtensionWorkspaceSection } from './extension-ops-sections';
import { PluginUninstallDialog } from './plugin-card';
import { PluginItemGroups, type PluginGroupKind } from './plugin-item-groups';
import { PluginListAppsList } from './plugin-list-apps';
import type { usePluginListApps } from './plugin-list-apps-state';
import { PluginListKindList } from './plugin-list-kind';
import {
  PluginListBanners,
  PluginListFilteredEmpty,
  PluginListPlaceholder,
  PluginListUnlisted,
} from './plugin-list-states';
import {
  KIND_ROWS,
  matchesInstalledStatus,
  useExtensionMatches,
  useInstalledOpsEntries,
  usePluginMatches,
} from './use-extension-matches';
import type { ExtensionItemKind, PluginPageFocus } from './use-extension-route';
import type { Extensions } from './use-extensions';
import { MARKETPLACE_CATALOG_KEY } from './use-marketplace-catalog';
import type { PluginItemActions } from './use-plugin-item-actions';
import { usePluginLabels } from './use-plugin-labels';

function isCapabilityKind(kind: InstalledFilterState['kind']): kind is PluginGroupKind {
  return kind === 'skill' || kind === 'command' || kind === 'agent' || kind === 'mcp';
}

/**
 * The Installed view of Settings › Extensions: calm macOS grouped operations lists for installed
 * plugins, user apps, and built-in/workspace hosts, plus capability-expanded lists, driven by the
 * unified Filter Popover state.
 */
export function ExtensionInstalledView({
  extensions,
  apps,
  catalogEntries,
  query,
  actions,
  filter,
  onFilterChange,
  onResetFilters,
  onClearSearch,
  onJumpToExplore,
  onOpenPlugin,
  onOpenItem,
  onOpenApp,
  onInstall,
  onUpdate,
  onCreate,
}: {
  extensions: Extensions;
  apps: ReturnType<typeof usePluginListApps>;
  catalogEntries: readonly MarketplaceCatalogEntry[];
  query: string;
  actions: PluginItemActions;
  filter: InstalledFilterState;
  onFilterChange: (patch: Partial<InstalledFilterState>) => void;
  onResetFilters: () => void;
  onClearSearch: () => void;
  onJumpToExplore: () => void;
  onOpenPlugin: (id: string, focus?: PluginPageFocus) => void;
  onOpenItem: (pluginId: string, kind: ExtensionItemKind, name: string) => void;
  onOpenApp: (appId: string) => void;
  onInstall: () => void;
  onUpdate: (id: string) => void;
  onCreate: (kind: PersonalCreateKind) => void;
}) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  const { connected, plugins, skills, agents, mcp, commands, busy, pluginMutations } = extensions;
  const [uninstalling, setUninstalling] = useState<PluginSummary | null>(null);

  const list = plugins.plugins ?? [];
  const agentRows = agents.agents?.agents ?? [];
  const mcpRows = mcp.mcp?.servers ?? [];
  const catalogs = {
    commands,
    skills: skills.skills?.skills ?? [],
    agents: agentRows,
    mcp: mcpRows,
  };
  const catalogById = useMemo(() => buildCatalogMap(catalogEntries), [catalogEntries]);
  const loadedCatalogs = {
    commands: extensions.commandsLoaded ? commands : null,
    skills: skills.skills?.skills ?? null,
    agents: agents.agents?.agents ?? null,
    mcp: mcp.mcp?.servers ?? null,
  };

  const searching = Boolean(query.trim());
  const hasActiveFilters = countInstalledActiveFilters(filter) > 0;
  const busyPluginId = busy?.kind === 'plugin' ? busy.id : null;
  const reading = plugins.plugins === null && extensions.firstRead;
  const kindLoaded = (kind: PluginGroupKind) =>
    plugins.plugins !== null && loadedCatalogs[KIND_ROWS[kind]] !== null;

  const items = useExtensionMatches(query, catalogs);
  const pluginMatches = usePluginMatches(query, list, catalogs, catalogById);
  const { installedPlugins, appEntries, matchedHosts } = useInstalledOpsEntries(
    query,
    list,
    apps.apps,
    catalogById,
    mcpRows,
  );
  const capabilityGroups = searching
    ? pluginMatches.filter(
        (group) =>
          group.commands.length + group.skills.length + group.agents.length + group.mcp.length > 0,
      )
    : [];

  const setPluginEnabled = (id: string, enabled: boolean) =>
    extensions.setPluginEnabled(id, enabled);
  const filteredEmpty = (
    <PluginListFilteredEmpty
      query={query}
      hasActiveFilters={hasActiveFilters}
      onResetFilters={onResetFilters}
      onClearSearch={onClearSearch}
      onJumpToExplore={onJumpToExplore}
    />
  );

  const renderBody = (): ReactNode => {
    if (filter.kind === 'apps') {
      return (
        <PluginListAppsList
          apps={apps}
          reading={plugins.plugins === null && plugins.loading}
          plugins={list}
          mcpRows={mcpRows}
          status={filter.status}
          query={query}
          hasActiveFilters={hasActiveFilters}
          connected={connected}
          busyPluginId={busyPluginId}
          onShow={onOpenApp}
          onEnabled={setPluginEnabled}
          onClearSearch={onClearSearch}
          onResetFilters={onResetFilters}
          onJumpToExplore={onJumpToExplore}
        />
      );
    }

    if (isCapabilityKind(filter.kind)) {
      return (
        <PluginListKindList
          kind={filter.kind}
          status={filter.status}
          plugins={list}
          catalogById={catalogById}
          mcpRows={mcpRows}
          items={items}
          loaded={!reading && kindLoaded(filter.kind)}
          query={query}
          hasActiveFilters={hasActiveFilters}
          agentRows={agentRows}
          connected={connected}
          busy={busy}
          mcpBusyId={mcp.busyId}
          mcpIssues={mcp.issues}
          actions={actions}
          onOpenItem={onOpenItem}
          onCreate={onCreate}
          onClearSearch={onClearSearch}
          onResetFilters={onResetFilters}
          onJumpToExplore={onJumpToExplore}
        />
      );
    }

    if (reading) return <PluginListPlaceholder />;

    if (!list.length && !appEntries.length) {
      return (
        <PluginListUnlisted
          error={plugins.error}
          loaded={plugins.plugins !== null}
          disconnected={extensions.serviceState === 'disconnected'}
          onRetry={() => plugins.refresh()}
          onInstall={onInstall}
          onCreate={() => onCreate('plugin')}
        />
      );
    }

    if (filter.kind === 'workspace') {
      return matchedHosts.length ? (
        <ExtensionWorkspaceSection
          hosts={matchedHosts}
          connected={connected}
          busyPluginId={busyPluginId}
          onOpenPlugin={onOpenPlugin}
          onSetPluginEnabled={setPluginEnabled}
        />
      ) : (
        filteredEmpty
      );
    }

    const scopedInstalled =
      filter.kind === 'plugins' ? installedPlugins : [...installedPlugins, ...appEntries];
    const filteredInstalled = scopedInstalled.filter(
      (entry) =>
        (!searching || entry.match !== null) && matchesInstalledStatus(entry, filter.status),
    );
    const visibleHosts = filter.kind === 'all' && filter.status === 'all' ? matchedHosts : [];
    const showCapabilities = searching && filter.kind === 'all' && filter.status === 'all';
    const hasAnyResults =
      filteredInstalled.length > 0 ||
      visibleHosts.length > 0 ||
      (showCapabilities && capabilityGroups.length > 0);

    if (!hasAnyResults) return filteredEmpty;

    return (
      <>
        <ExtensionOpsSections
          items={filteredInstalled}
          filter={filter}
          searching={searching}
          appControls={apps.controls}
          connected={connected}
          busyPluginId={busyPluginId}
          mcpBusyId={mcp.busyId}
          onFilterChange={onFilterChange}
          onOpenPlugin={onOpenPlugin}
          onOpenItem={onOpenItem}
          onOpenApp={onOpenApp}
          onSetPluginEnabled={setPluginEnabled}
          onUpdate={onUpdate}
          onUninstall={setUninstalling}
          onRequestMcpApproval={actions.mcpRequestApproval}
        />
        <ExtensionWorkspaceSection
          hosts={visibleHosts}
          connected={connected}
          busyPluginId={busyPluginId}
          onOpenPlugin={onOpenPlugin}
          onSetPluginEnabled={setPluginEnabled}
        />
        {showCapabilities && capabilityGroups.length ? (
          <div className="settings-extension-results">
            {capabilityGroups.map((group) => (
              <PluginItemGroups
                key={group.plugin.id}
                plugin={group.plugin}
                titlePrefix={labels.name(group.plugin)}
                items={group}
                agentRows={agentRows}
                connected={connected}
                busy={busy}
                mcpBusyId={mcp.busyId}
                mcpIssues={mcp.issues}
                actions={actions}
                onOpen={(kind, itemName) => onOpenItem(group.plugin.id, kind, itemName)}
              />
            ))}
          </div>
        ) : null}
      </>
    );
  };

  return (
    <>
      <div className="settings-extension-body">
        <ScrollArea
          className="settings-extension-scroll settings-page-scroll"
          viewportClassName="[&>div]:flex! [&>div]:flex-col [&>div]:min-h-full"
          gutter="none"
          scrollShadow
        >
          <div className="settings-extension-list">
            {!reading ? (
              <PluginListBanners extensions={extensions} hasPlugins={list.length > 0} />
            ) : null}
            {renderBody()}
          </div>
        </ScrollArea>
      </div>
      <PluginUninstallDialog
        name={uninstalling ? labels.name(uninstalling) : null}
        onCancel={() => setUninstalling(null)}
        onConfirm={() => {
          const target = uninstalling;
          setUninstalling(null);
          if (!target) return;
          void pluginMutations.uninstall(target.id).then((ok) => {
            if (!ok) return;
            void queryClient.invalidateQueries({ queryKey: MARKETPLACE_CATALOG_KEY });
            showToast({
              kind: 'info',
              text: t('extensions.plugins.uninstalled', { name: labels.name(target) }),
            });
          });
        }}
      />
      {apps.dialog}
    </>
  );
}
