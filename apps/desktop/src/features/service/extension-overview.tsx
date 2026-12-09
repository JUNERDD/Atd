import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Tabs, TabsList, TabsTrigger } from '@atd/ui/components/tabs';
import type { useCompositionQuery } from '@atd/ui/lib/ime';
import { SettingsHeading } from '../settings/settings-heading';
import { SettingsSearchField } from '../settings/settings-search-field';
import { ExtensionAddMenu, type PersonalCreateKind } from './extension-add-menu';
import {
  buildCatalogMap,
  computeInstalledStatusCounts,
  type ExploreFilterState,
  type ExtensionBrowseMode,
  type InstalledFilterState,
} from './extension-filter-model';
import { ExtensionActiveFilterChips, ExtensionFilterPopover } from './extension-filter-popover';
import { ExtensionInstalledView } from './extension-installed-view';
import { MarketplaceExplore } from './marketplace-explore';
import { listedApp } from './plugin-list-app-labels';
import { usePluginListApps } from './plugin-list-apps-state';
import type { ExtensionItemKind } from './use-extension-route';
import type { Extensions } from './use-extensions';
import { useMarketplaceCatalog } from './use-marketplace-catalog';
import type { PluginItemActions } from './use-plugin-item-actions';
import './extension-overview.css';

/**
 * Top-level `Explore | Installed` browse mode toggle (`App / Marketplace navigation · Rhea`,
 * Figma `5161:28`). Uses the Rhea `TabsList` height (`h-8`) so it sits flush beside the search
 * field, Filter popover trigger, and Add menu in `SettingsHeading`.
 */
function ExtensionBrowseModeToggle({
  mode,
  attentionCount,
  onChange,
}: {
  mode: ExtensionBrowseMode;
  attentionCount: number;
  onChange: (mode: ExtensionBrowseMode) => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <Tabs
      value={mode}
      onValueChange={(value) => {
        if (value === 'explore' || value === 'installed') onChange(value);
      }}
    >
      <TabsList aria-label={t('extensions.marketplace.browseModeLabel')}>
        <TabsTrigger value="explore" className="px-2.5">
          {t('extensions.marketplace.exploreTab')}
        </TabsTrigger>
        <TabsTrigger value="installed" className="px-2.5">
          <span>{t('extensions.marketplace.installedTab')}</span>
          {attentionCount > 0 ? (
            <span className="extension-status-dot" data-tone="amber" aria-hidden />
          ) : null}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

/**
 * The Extensions overview (Proposal B): a single calm toolbar with the `Explore | Installed`
 * browse mode toggle, search field, unified Filter popover, and Add menu, plus dismissible active
 * filter chips that collapse to zero height at rest. Mode and filter state live in
 * `ServiceSettings` so navigating into a sub-page and back preserves them.
 */
export function ExtensionOverview({
  extensions,
  search,
  actions,
  mode,
  onModeChange,
  exploreFilter,
  onExploreFilterChange,
  onResetExploreFilters,
  installedFilter,
  onInstalledFilterChange,
  onResetInstalledFilters,
  onOpenPlugin,
  onOpenItem,
  onOpenApp,
  onInstall,
  onUpdate,
  onCreate,
}: {
  extensions: Extensions;
  search: ReturnType<typeof useCompositionQuery>;
  actions: PluginItemActions;
  mode: ExtensionBrowseMode;
  onModeChange: (mode: ExtensionBrowseMode) => void;
  exploreFilter: ExploreFilterState;
  onExploreFilterChange: (patch: Partial<ExploreFilterState>) => void;
  onResetExploreFilters: () => void;
  installedFilter: InstalledFilterState;
  onInstalledFilterChange: (patch: Partial<InstalledFilterState>) => void;
  onResetInstalledFilters: () => void;
  onOpenPlugin: (id: string, focus?: 'config') => void;
  onOpenItem: (pluginId: string, kind: ExtensionItemKind, name: string) => void;
  /** Opens one app's page (`ExtensionAppPage`). */
  onOpenApp: (appId: string) => void;
  onInstall: (installSlug?: string) => void;
  onUpdate: (id: string) => void;
  onCreate: (kind: PersonalCreateKind) => void;
}) {
  const { t } = useTranslation('settings');
  const { t: tApps } = useTranslation('apps');
  const { connected, plugins, busy, pluginMutations } = extensions;
  const catalog = useMarketplaceCatalog();
  const apps = usePluginListApps();
  const searchRef = useRef<HTMLInputElement>(null);

  const pluginRows = plugins.plugins;
  const mcpServers = extensions.mcp.mcp?.servers;
  const skillList = extensions.skills.skills?.skills;
  const agentList = extensions.agents.agents?.agents;
  const commandList = extensions.commands;
  const catalogById = useMemo(() => buildCatalogMap(catalog.plugins), [catalog.plugins]);
  const listedApps = useMemo(() => (apps.apps ?? []).map(listedApp), [apps.apps]);
  const hasAnyApps = listedApps.length > 0 || (pluginRows ?? []).some((row) => Boolean(row.app));

  const globalAttentionCount = useMemo(
    () =>
      computeInstalledStatusCounts({
        kind: 'all',
        plugins: pluginRows ?? [],
        apps: listedApps,
        catalogById,
        mcpRows: mcpServers ?? [],
        skills: skillList ?? [],
        commands: commandList,
        agents: agentList ?? [],
      }).attention,
    [pluginRows, listedApps, catalogById, mcpServers, skillList, commandList, agentList],
  );

  const scopedStatusCounts = useMemo(
    () =>
      computeInstalledStatusCounts({
        kind: installedFilter.kind,
        plugins: pluginRows ?? [],
        apps: listedApps,
        catalogById,
        mcpRows: mcpServers ?? [],
        skills: skillList ?? [],
        commands: commandList,
        agents: agentList ?? [],
      }),
    [
      installedFilter.kind,
      pluginRows,
      listedApps,
      catalogById,
      mcpServers,
      skillList,
      commandList,
      agentList,
    ],
  );

  function jumpToExplore() {
    onModeChange('explore');
    onExploreFilterChange({ shelf: 'all' });
  }

  const clearSearch = () => {
    search.change('');
    searchRef.current?.focus();
  };

  // Never disable the search input while it holds text so a query can always be edited or cleared.
  const hasSearchInput = search.text.length > 0 || search.query.trim().length > 0;
  const searchDisabled =
    mode === 'explore' || hasSearchInput
      ? false
      : installedFilter.kind === 'apps'
        ? !hasAnyApps
        : !pluginRows?.length;

  return (
    <section className="settings-extension-settings" aria-label={t('extensions.title')}>
      <SettingsHeading
        title={t('extensions.title')}
        description={t('extensions.overviewDescription')}
      >
        <ExtensionBrowseModeToggle
          mode={mode}
          attentionCount={globalAttentionCount}
          onChange={onModeChange}
        />
        <SettingsSearchField
          search={search}
          ref={searchRef}
          aria-label={
            mode === 'explore'
              ? t('extensions.marketplace.searchLabel')
              : installedFilter.kind === 'apps'
                ? tApps('settings.searchLabel')
                : t('extensions.searchLabel')
          }
          placeholder={
            mode === 'explore'
              ? t('extensions.marketplace.searchPlaceholder')
              : installedFilter.kind === 'apps'
                ? tApps('settings.searchPlaceholder')
                : t('extensions.plugins.searchInstalledPlaceholder')
          }
          disabled={searchDisabled}
        />
        <ExtensionFilterPopover
          mode={mode}
          exploreFilter={exploreFilter}
          installedFilter={installedFilter}
          statusCounts={scopedStatusCounts}
          hasAttentionHint={mode === 'installed' && globalAttentionCount > 0}
          onExploreChange={onExploreFilterChange}
          onInstalledChange={onInstalledFilterChange}
          onReset={mode === 'explore' ? onResetExploreFilters : onResetInstalledFilters}
        />
        <ExtensionAddMenu
          disabled={!connected || busy !== null}
          onInstall={() => onInstall()}
          onCreate={onCreate}
        />
      </SettingsHeading>
      <ExtensionActiveFilterChips
        mode={mode}
        exploreFilter={exploreFilter}
        installedFilter={installedFilter}
        onExploreChange={onExploreFilterChange}
        onInstalledChange={onInstalledFilterChange}
        onClearAll={mode === 'explore' ? onResetExploreFilters : onResetInstalledFilters}
      />
      {mode === 'explore' ? (
        <MarketplaceExplore
          query={search.query}
          shelf={exploreFilter.shelf}
          hideInstalled={exploreFilter.hideInstalled}
          connected={connected}
          onShelfChange={(shelf) => onExploreFilterChange({ shelf })}
          onResetFilters={onResetExploreFilters}
          onClearSearch={clearSearch}
          onOpenPlugin={(id) => onOpenPlugin(id)}
          onReviewInstall={(slug) => onInstall(slug)}
          onUninstallPlugin={pluginMutations.uninstall}
        />
      ) : (
        <ExtensionInstalledView
          extensions={extensions}
          apps={apps}
          catalogEntries={catalog.plugins}
          query={search.query}
          actions={actions}
          filter={installedFilter}
          onFilterChange={onInstalledFilterChange}
          onResetFilters={onResetInstalledFilters}
          onClearSearch={clearSearch}
          onJumpToExplore={jumpToExplore}
          onOpenPlugin={onOpenPlugin}
          onOpenItem={onOpenItem}
          onOpenApp={onOpenApp}
          onInstall={() => onInstall()}
          onUpdate={onUpdate}
          onCreate={onCreate}
        />
      )}
    </section>
  );
}
