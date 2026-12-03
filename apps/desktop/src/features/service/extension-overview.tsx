import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginSummary } from '@atd/agent-contracts';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import type { useCompositionQuery } from '@atd/ui/lib/ime';
import { showToast } from '../../components/toast-store';
import { SettingsHeading } from '../settings/settings-heading';
import { SettingsSearchField } from '../settings/settings-search-field';
import { ExtensionAddMenu, type PersonalCreateKind } from './extension-add-menu';
import { ExtensionLoadError } from './extension-detail-fields';
import { ExtensionGroup } from './extension-group';
import { BuiltinBackupNotices } from './extension-skill-builtin';
import { McpApprovalNotice } from './mcp-approval-notice';
import { PluginItemGroups, type PluginGroupKind } from './plugin-item-groups';
import { PluginCard, PluginUninstallDialog } from './plugin-card';
import { listedApp, usePluginAppLabels } from './plugin-list-app-labels';
import { PluginAppCard, PluginListAppsList } from './plugin-list-apps';
import { usePluginListApps } from './plugin-list-apps-state';
import { PluginListFilterTabs, type PluginListFilter } from './plugin-list-filter';
import { PluginListKindList } from './plugin-list-kind';
import {
  PluginListNoMatches,
  PluginListPlaceholder,
  PluginListUnlisted,
} from './plugin-list-states';
import { PLUGIN_SECTIONS, pluginSection } from './plugin-rows';
import type { Extensions } from './use-extensions';
import type { ExtensionItemKind } from './use-extension-route';
import {
  KIND_ROWS,
  pluginListCounts,
  useExtensionMatches,
  usePluginMatches,
} from './use-extension-matches';
import type { PluginItemActions } from './use-plugin-item-actions';
import { usePluginLabels } from './use-plugin-labels';

/**
 * The Extensions list: the heading with search and the Add menu, then the filter tabs, then the
 * scrolling list of the chosen filter. All lists every plugin as a card under Built-in, then
 * Personal & shared (Personal, the shared skills folder and every installed plugin); an app's
 * plugin shows as the app (`PluginAppCard`). A search there spans the plugins and everything they
 * contribute, so the sections step aside for the matching plugins' cards, then each plugin's
 * matching items by kind. All opens with the one-time notice that MCP servers need approving and
 * a notice for each built-in skill an update replaced (with where the user's copy went), each
 * until it is dismissed. Until All has plugins it says why: loading, a failed read (with Try
 * again), a disconnected service, or none installed; a failed later read keeps the cards and shows
 * its error above them. Skills, Commands, Subagents and MCP each list that kind's items from every
 * plugin (`PluginListKindList`), and their search matches those items alone. Apps lists every app
 * the agent built (`PluginListAppsList`), migrated to a plugin or not, and its search matches the
 * apps alone.
 */
export function ExtensionOverview({
  extensions,
  search,
  actions,
  filter,
  onFilterChange,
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
  filter: PluginListFilter;
  onFilterChange: (filter: PluginListFilter) => void;
  onOpenPlugin: (id: string, focus?: 'config') => void;
  onOpenItem: (pluginId: string, kind: ExtensionItemKind, name: string) => void;
  /** Opens one app's page (`ExtensionAppPage`). */
  onOpenApp: (appId: string) => void;
  onInstall: () => void;
  onUpdate: (id: string) => void;
  onCreate: (kind: PersonalCreateKind) => void;
}) {
  const { t } = useTranslation('settings');
  const { t: tApps } = useTranslation('apps');
  const labels = usePluginLabels();
  const appLabels = usePluginAppLabels();
  const { connected, plugins, skills, agents, mcp, commands, busy, pluginMutations } = extensions;
  const apps = usePluginListApps();
  const [uninstalling, setUninstalling] = useState<PluginSummary | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const list = plugins.plugins ?? [];
  const agentRows = agents.agents?.agents ?? [];
  const catalogs = {
    commands,
    skills: skills.skills?.skills ?? [],
    agents: agentRows,
    mcp: mcp.mcp?.servers ?? [],
  };
  const groups = usePluginMatches(search.query, list, catalogs);
  const items = useExtensionMatches(search.query, catalogs);
  // Each catalog as the kind tabs list and count it: null until it has loaded.
  const loadedCatalogs = {
    commands: extensions.commandsLoaded ? commands : null,
    skills: skills.skills?.skills ?? null,
    agents: agents.agents?.agents ?? null,
    mcp: mcp.mcp?.servers ?? null,
  };
  const counts = pluginListCounts(plugins.plugins, loadedCatalogs, apps.apps?.length ?? null);
  // Until the lists' first reads end the filter tabs wait, hidden, and every list shows its
  // placeholder, so the tabs, their counts and the list appear together.
  const reading = counts === null && (extensions.firstRead || (apps.apps === null && apps.loading));
  const kindLoaded = (kind: PluginGroupKind) =>
    plugins.plugins !== null && loadedCatalogs[KIND_ROWS[kind]] !== null;
  const searching = Boolean(search.query.trim());
  const replacedSkills = (skills.skills?.skills ?? []).flatMap(({ name, builtin }) =>
    builtin?.backupPath ? [{ name, id: builtin.id, backupPath: builtin.backupPath }] : [],
  );
  const clearSearch = () => {
    search.change('');
    searchRef.current?.focus();
  };

  const card = (plugin: PluginSummary, match: (typeof groups)[number]['match'] = null) => {
    const pluginBusy = busy?.kind === 'plugin' && busy.id === plugin.id;
    const onEnabled = (enabled: boolean) => extensions.setPluginEnabled(plugin.id, enabled);
    // An app's plugin (its id is the app's, C38 §1) shows as the app: as the app list has it once
    // that answers, from the plugin until then.
    if (plugin.app) {
      const listed = apps.apps?.find(({ id }) => id === plugin.id);
      return (
        <PluginAppCard
          key={plugin.id}
          app={listed ? listedApp(listed) : appLabels.pluginApp(plugin, plugin.app)}
          plugin={plugin}
          controls={apps.controls}
          match={match}
          connected={connected}
          pluginBusy={pluginBusy}
          onShow={() => onOpenApp(plugin.id)}
          onEnabled={onEnabled}
        />
      );
    }
    return (
      <PluginCard
        key={plugin.id}
        plugin={plugin}
        match={match}
        connected={connected}
        busy={pluginBusy}
        onOpen={() => onOpenPlugin(plugin.id)}
        onEnabled={onEnabled}
        onUpdate={() => onUpdate(plugin.id)}
        onConfigure={() => onOpenPlugin(plugin.id, 'config')}
        onUninstall={() => setUninstalling(plugin)}
      />
    );
  };
  // The panel owns the scrollbar; the heading, search and filter tabs stay put above it.
  const scroll = (content: ReactNode) => (
    <ScrollArea
      className="settings-extension-scroll settings-page-scroll"
      viewportClassName="[&>div]:flex! [&>div]:flex-col [&>div]:min-h-full"
      gutter="none"
      scrollShadow
    >
      <div className="settings-extension-list">{content}</div>
    </ScrollArea>
  );

  const matched = groups.filter((group) => group.match);
  const results = groups.length ? (
    <div className="settings-extension-results">
      {matched.length ? (
        <ExtensionGroup
          title={t('extensions.plugins.resultsPlugins')}
          empty=""
          loading={false}
          hasRows
          cards
        >
          {matched.map((group) => card(group.plugin, group.match))}
        </ExtensionGroup>
      ) : null}
      {groups.map((group) => (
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
  ) : (
    <PluginListNoMatches query={search.query} onClear={clearSearch} />
  );

  const sections = PLUGIN_SECTIONS.map((section) => {
    const rows = list.filter((plugin) => pluginSection(plugin) === section);
    // Built-in always holds System and Personal & shared holds Personal once the list loads.
    if (!rows.length) return null;
    return (
      <ExtensionGroup
        key={section}
        title={t(`extensions.plugins.sections.${section}`)}
        empty=""
        loading={plugins.loading}
        hasRows
        cards
      >
        {rows.map((plugin) => card(plugin))}
      </ExtensionGroup>
    );
  });

  const all = (
    <>
      {mcp.mcp?.approvalNotice ? (
        <McpApprovalNotice disabled={!connected} onDismiss={() => mcp.dismissApprovalNotice()} />
      ) : null}
      <BuiltinBackupNotices
        skills={replacedSkills}
        disabled={!connected || busy !== null}
        onDismiss={(id) => void extensions.mutations.dismissBuiltinBackup(id)}
      />
      {list.length && plugins.error ? (
        <ExtensionLoadError
          message={t('extensions.plugins.loadFailed', { message: plugins.error })}
          onRetry={() => plugins.refresh()}
        />
      ) : null}
      {!list.length ? (
        <PluginListUnlisted
          error={plugins.error}
          loaded={plugins.plugins !== null}
          disconnected={extensions.serviceState === 'disconnected'}
          onRetry={() => plugins.refresh()}
          onInstall={onInstall}
          onCreate={() => onCreate('plugin')}
        />
      ) : searching ? (
        results
      ) : (
        sections
      )}
    </>
  );

  return (
    <section className="settings-extension-settings" aria-label={t('extensions.title')}>
      <SettingsHeading
        title={t('extensions.title')}
        description={t('extensions.plugins.description')}
      >
        <SettingsSearchField
          search={search}
          ref={searchRef}
          aria-label={
            filter === 'apps' ? tApps('settings.searchLabel') : t('extensions.searchLabel')
          }
          placeholder={
            filter === 'apps'
              ? tApps('settings.searchPlaceholder')
              : t('extensions.plugins.searchPlaceholder')
          }
          disabled={filter === 'apps' ? !apps.apps?.length : !list.length}
        />
        <ExtensionAddMenu
          disabled={!connected || busy !== null}
          onInstall={onInstall}
          onCreate={onCreate}
        />
      </SettingsHeading>
      <PluginListFilterTabs
        filter={filter}
        counts={counts}
        reading={reading}
        onChange={onFilterChange}
      >
        {scroll(
          filter === 'all' ? (
            reading ? (
              <PluginListPlaceholder />
            ) : (
              all
            )
          ) : filter !== 'apps' ? (
            <PluginListKindList
              kind={filter}
              plugins={list}
              items={items}
              loaded={!reading && kindLoaded(filter)}
              query={search.query}
              agentRows={agentRows}
              connected={connected}
              busy={busy}
              mcpBusyId={mcp.busyId}
              mcpIssues={mcp.issues}
              actions={actions}
              onOpenItem={onOpenItem}
              onCreate={onCreate}
              onClearSearch={clearSearch}
            />
          ) : (
            <PluginListAppsList
              apps={apps}
              reading={reading}
              plugins={list}
              query={search.query}
              connected={connected}
              busyPluginId={busy?.kind === 'plugin' ? busy.id : null}
              onShow={onOpenApp}
              onEnabled={(appId, enabled) => extensions.setPluginEnabled(appId, enabled)}
              onClearSearch={clearSearch}
            />
          ),
        )}
      </PluginListFilterTabs>
      <PluginUninstallDialog
        name={uninstalling ? labels.name(uninstalling) : null}
        onCancel={() => setUninstalling(null)}
        onConfirm={() => {
          const target = uninstalling;
          setUninstalling(null);
          if (!target) return;
          void pluginMutations.uninstall(target.id).then((ok) => {
            if (!ok) return;
            showToast({
              kind: 'info',
              text: t('extensions.plugins.uninstalled', { name: labels.name(target) }),
            });
          });
        }}
      />
      {apps.dialog}
    </section>
  );
}
