import { ChevronDown, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MARKETPLACE_CATEGORIES, type PluginSummary } from '@atd/agent-contracts';
import type { InstalledFilterState } from './extension-filter-model';
import { ExtensionHostOpsRow, ExtensionOpsGroup, ExtensionPluginOpsRow } from './extension-ops-row';
import { ExtensionAppOpsRow } from './plugin-list-apps';
import type { PluginListApps } from './plugin-list-apps-state';
import type { InstalledOpsEntry, MatchedHostEntry } from './use-extension-matches';
import type { ExtensionItemKind, PluginPageFocus } from './use-extension-route';
import { usePluginLabels } from './use-plugin-labels';

type SourceBucket = 'catalog' | 'app' | 'local' | 'git' | 'npm' | 'agent' | 'other';
const SOURCE_ORDER: readonly SourceBucket[] = [
  'catalog',
  'app',
  'local',
  'git',
  'npm',
  'agent',
  'other',
];

function entrySourceBucket(entry: InstalledOpsEntry): SourceBucket {
  if (entry.kind === 'app') return 'app';
  const kind = entry.plugin.source?.kind;
  if (
    kind === 'catalog' ||
    kind === 'local' ||
    kind === 'git' ||
    kind === 'npm' ||
    kind === 'agent'
  ) {
    return kind;
  }
  if (entry.catalogEntry !== undefined) return 'catalog';
  return 'other';
}

/**
 * Renders filtered installed plugins and apps as calm macOS grouped operations lists: flat when
 * narrowed to a single status, or grouped by status (Attention -> Enabled -> collapsible Disabled),
 * category, or source.
 */
export function ExtensionOpsSections({
  items,
  filter,
  searching,
  appControls,
  connected,
  busyPluginId,
  mcpBusyId,
  onFilterChange,
  onOpenPlugin,
  onOpenItem,
  onOpenApp,
  onSetPluginEnabled,
  onUpdate,
  onUninstall,
  onRequestMcpApproval,
}: {
  items: readonly InstalledOpsEntry[];
  filter: InstalledFilterState;
  searching: boolean;
  appControls: PluginListApps['controls'];
  connected: boolean;
  busyPluginId: string | null;
  mcpBusyId: string | null;
  onFilterChange: (patch: Partial<InstalledFilterState>) => void;
  onOpenPlugin: (id: string, focus?: PluginPageFocus) => void;
  onOpenItem: (pluginId: string, kind: ExtensionItemKind, name: string) => void;
  onOpenApp: (appId: string) => void;
  onSetPluginEnabled: (id: string, enabled: boolean) => void;
  onUpdate: (id: string) => void;
  onUninstall: (plugin: PluginSummary) => void;
  onRequestMcpApproval: (serverId: string) => void;
}) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  if (!items.length) return null;

  const renderEntry = (entry: InstalledOpsEntry) => {
    if (entry.kind === 'app') {
      return (
        <ExtensionAppOpsRow
          key={entry.id}
          app={entry.app}
          plugin={entry.plugin}
          attention={entry.attention}
          controls={appControls}
          match={entry.match}
          connected={connected}
          pluginBusy={busyPluginId === entry.id}
          onShow={() => onOpenApp(entry.id)}
          onEnabled={(enabled) => onSetPluginEnabled(entry.id, enabled)}
        />
      );
    }
    const { plugin } = entry;
    return (
      <ExtensionPluginOpsRow
        key={entry.id}
        plugin={plugin}
        catalogEntry={entry.catalogEntry}
        attention={entry.attention}
        availableUpdateVersion={entry.availableUpdateVersion}
        match={entry.match}
        connected={connected}
        busy={
          busyPluginId === plugin.id ||
          (entry.attention?.serverId !== undefined && mcpBusyId === entry.attention.serverId)
        }
        onOpen={() => onOpenPlugin(plugin.id)}
        onReview={() => onOpenPlugin(plugin.id, 'review')}
        onEnabled={(enabled) => onSetPluginEnabled(plugin.id, enabled)}
        onUpdate={() => onUpdate(plugin.id)}
        onConfigure={() => onOpenPlugin(plugin.id, 'config')}
        onUninstall={() => onUninstall(plugin)}
        onOpenItem={(kind, name) => onOpenItem(plugin.id, kind, name)}
        onRequestMcpApproval={onRequestMcpApproval}
      />
    );
  };

  if (filter.status !== 'all') {
    return (
      <section className="settings-extension-group" aria-label={t('extensions.title')}>
        <ExtensionOpsGroup>{items.map(renderEntry)}</ExtensionOpsGroup>
      </section>
    );
  }

  if (filter.groupBy === 'category') {
    const sections: Array<{ key: string; title: string; rows: InstalledOpsEntry[] }> = [];
    for (const category of MARKETPLACE_CATEGORIES) {
      const rows = items.filter(
        (item) => item.kind === 'plugin' && item.catalogEntry?.category === category,
      );
      if (rows.length) {
        sections.push({
          key: `cat:${category}`,
          title: t('extensions.plugins.opsSections.categoryCount', {
            label: t(`extensions.marketplace.shelves.${category}`),
            count: rows.length,
          }),
          rows,
        });
      }
    }
    if (filter.kind === 'all') {
      const appRows = items.filter((item) => item.kind === 'app');
      if (appRows.length) {
        sections.push({
          key: 'cat:apps',
          title: t('extensions.plugins.opsSections.categoryCount', {
            label: t('extensions.plugins.opsSections.appsCategory'),
            count: appRows.length,
          }),
          rows: appRows,
        });
      }
    }
    const otherRows = items.filter((item) => item.kind === 'plugin' && !item.catalogEntry);
    if (otherRows.length) {
      sections.push({
        key: 'cat:other',
        title: t('extensions.plugins.opsSections.categoryCount', {
          label: t('extensions.plugins.opsSections.otherCategory'),
          count: otherRows.length,
        }),
        rows: otherRows,
      });
    }
    return (
      <>
        {sections.map((section) => (
          <section
            key={section.key}
            className="settings-extension-group"
            aria-label={section.title}
          >
            <h3 className="px-1 text-xs font-medium text-muted-foreground">{section.title}</h3>
            <ExtensionOpsGroup>{section.rows.map(renderEntry)}</ExtensionOpsGroup>
          </section>
        ))}
      </>
    );
  }

  if (filter.groupBy === 'source') {
    const sourceLabel = (bucket: SourceBucket) => {
      if (bucket === 'app') return t('extensions.plugins.opsSections.appsCategory');
      if (bucket === 'other') return t('extensions.plugins.opsSections.otherCategory');
      return labels.source(bucket);
    };
    const sections = SOURCE_ORDER.flatMap((bucket) => {
      const rows = items.filter((item) => entrySourceBucket(item) === bucket);
      if (!rows.length) return [];
      const title = t('extensions.plugins.opsSections.categoryCount', {
        label: sourceLabel(bucket),
        count: rows.length,
      });
      return [{ key: `src:${bucket}`, title, rows }];
    });
    return (
      <>
        {sections.map((section) => (
          <section
            key={section.key}
            className="settings-extension-group"
            aria-label={section.title}
          >
            <h3 className="px-1 text-xs font-medium text-muted-foreground">{section.title}</h3>
            <ExtensionOpsGroup>{section.rows.map(renderEntry)}</ExtensionOpsGroup>
          </section>
        ))}
      </>
    );
  }

  // Default status grouping: strictly disjoint Attention -> Enabled -> collapsible Disabled.
  const attentionItems = items.filter((item) => item.attention !== null);
  const enabledItems = items.filter((item) => item.attention === null && item.enabled);
  const disabledItems = items.filter((item) => item.attention === null && !item.enabled);
  const expandDisabled = !filter.disabledCollapsed || searching;
  const attentionTitle = t('extensions.plugins.opsSections.attention', {
    count: attentionItems.length,
  });
  const enabledTitle = t('extensions.plugins.opsSections.enabled', {
    count: enabledItems.length,
  });
  const disabledTitle = t('extensions.plugins.opsSections.disabled', {
    count: disabledItems.length,
  });

  return (
    <>
      {attentionItems.length ? (
        <section className="settings-extension-group" aria-label={attentionTitle}>
          <h3 className="inline-flex items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground">
            <span className="extension-status-dot" data-tone="amber" aria-hidden />
            <span>{attentionTitle}</span>
          </h3>
          <ExtensionOpsGroup>{attentionItems.map(renderEntry)}</ExtensionOpsGroup>
        </section>
      ) : null}
      {enabledItems.length ? (
        <section className="settings-extension-group" aria-label={enabledTitle}>
          <h3 className="px-1 text-xs font-medium text-muted-foreground">{enabledTitle}</h3>
          <ExtensionOpsGroup>{enabledItems.map(renderEntry)}</ExtensionOpsGroup>
        </section>
      ) : null}
      {disabledItems.length ? (
        <section className="settings-extension-group" aria-label={disabledTitle}>
          <h3 className="m-0">
            <button
              type="button"
              aria-expanded={expandDisabled}
              className="inline-flex items-center gap-1 rounded-lg px-1 py-0.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
              onClick={() => onFilterChange({ disabledCollapsed: !filter.disabledCollapsed })}
            >
              {expandDisabled ? (
                <ChevronDown className="size-3.5 shrink-0" aria-hidden />
              ) : (
                <ChevronRight className="size-3.5 shrink-0" aria-hidden />
              )}
              <span>{disabledTitle}</span>
            </button>
          </h3>
          {expandDisabled ? (
            <ExtensionOpsGroup>{disabledItems.map(renderEntry)}</ExtensionOpsGroup>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

/** Quiet bottom/dedicated section for built-in and workspace host plugins. */
export function ExtensionWorkspaceSection({
  hosts,
  connected,
  busyPluginId,
  onOpenPlugin,
  onSetPluginEnabled,
}: {
  hosts: readonly MatchedHostEntry[];
  connected: boolean;
  busyPluginId: string | null;
  onOpenPlugin: (id: string) => void;
  onSetPluginEnabled: (id: string, enabled: boolean) => void;
}) {
  const { t } = useTranslation('settings');
  if (!hosts.length) return null;
  const title = t('extensions.plugins.opsSections.workspace');
  return (
    <section className="settings-extension-group" aria-label={title}>
      <h3 className="px-1 text-xs font-medium text-muted-foreground">{title}</h3>
      <ExtensionOpsGroup>
        {hosts.map(({ host, match }) => (
          <ExtensionHostOpsRow
            key={host.id}
            host={host}
            match={match}
            connected={connected}
            busy={busyPluginId === host.id}
            onOpen={() => onOpenPlugin(host.id)}
            onEnabled={(enabled) => onSetPluginEnabled(host.id, enabled)}
          />
        ))}
      </ExtensionOpsGroup>
    </section>
  );
}
