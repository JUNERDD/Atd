import { useId, type ReactNode } from 'react';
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

type PluginEntry = Extract<InstalledOpsEntry, { kind: 'plugin' }>;
type SourceBucket = 'catalog' | 'local' | 'git' | 'npm' | 'agent' | 'other';
const SOURCE_ORDER: readonly SourceBucket[] = ['catalog', 'local', 'git', 'npm', 'agent', 'other'];

function entrySourceBucket(entry: PluginEntry): SourceBucket {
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
  return entry.catalogEntry !== undefined ? 'catalog' : 'other';
}

function InstalledTypeSection({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section className="settings-extension-group" aria-labelledby={titleId}>
      <h3 id={titleId} className="px-1 text-xs font-medium text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

function InstalledSubgroup({
  title,
  attention = false,
  children,
}: {
  title: string;
  attention?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="settings-extension-group" aria-labelledby={titleId}>
      <h4
        id={titleId}
        className="inline-flex items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground"
      >
        {attention && <span className="extension-status-dot" data-tone="amber" aria-hidden />}
        {title}
      </h4>
      {children}
    </section>
  );
}

/** Keeps plugin and app lists distinct while applying the selected grouping within each kind. */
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

  const pluginRows = items.filter((entry) => entry.kind === 'plugin');
  const appRows = items.filter((entry) => entry.kind === 'app');
  const renderRows = (entries: readonly InstalledOpsEntry[]) => (
    <ExtensionOpsGroup>{entries.map(renderEntry)}</ExtensionOpsGroup>
  );

  const renderStatusGroups = (entries: readonly InstalledOpsEntry[], kind: 'plugin' | 'app') => {
    const attention = entries.filter((entry) => entry.attention !== null);
    const enabled = entries.filter((entry) => entry.attention === null && entry.enabled);
    const disabled = entries.filter((entry) => entry.attention === null && !entry.enabled);
    const collapsed = filter.disabledCollapsed[kind];
    const disabledTitle = t('extensions.plugins.opsSections.disabled', { count: disabled.length });

    return (
      <>
        {attention.length > 0 && (
          <InstalledSubgroup
            title={t('extensions.plugins.opsSections.attention', { count: attention.length })}
            attention
          >
            {renderRows(attention)}
          </InstalledSubgroup>
        )}
        {enabled.length > 0 &&
          (enabled.length === entries.length ? (
            renderRows(enabled)
          ) : (
            <InstalledSubgroup
              title={t('extensions.plugins.opsSections.enabled', { count: enabled.length })}
            >
              {renderRows(enabled)}
            </InstalledSubgroup>
          ))}
        {disabled.length > 0 &&
          (searching ? (
            <InstalledSubgroup title={disabledTitle}>{renderRows(disabled)}</InstalledSubgroup>
          ) : (
            <div className="settings-extension-group">
              <h4 className="m-0">
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  className="inline-flex items-center gap-1 rounded-lg px-1 py-0.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
                  onClick={() =>
                    onFilterChange({
                      disabledCollapsed: { ...filter.disabledCollapsed, [kind]: !collapsed },
                    })
                  }
                >
                  {collapsed ? (
                    <ChevronRight className="size-3.5 shrink-0" aria-hidden />
                  ) : (
                    <ChevronDown className="size-3.5 shrink-0" aria-hidden />
                  )}
                  <span>{disabledTitle}</span>
                </button>
              </h4>
              {!collapsed && renderRows(disabled)}
            </div>
          ))}
      </>
    );
  };

  const renderPluginGroups = () => {
    if (filter.status !== 'all') return renderRows(pluginRows);
    if (filter.groupBy === 'status') return renderStatusGroups(pluginRows, 'plugin');

    const other = t('extensions.plugins.opsSections.otherCategory');
    const buckets =
      filter.groupBy === 'category'
        ? [
            ...MARKETPLACE_CATEGORIES.map((category) => ({
              key: category,
              label: t(`extensions.marketplace.shelves.${category}`),
              rows: pluginRows.filter((entry) => entry.catalogEntry?.category === category),
            })),
            {
              key: 'other',
              label: other,
              rows: pluginRows.filter((entry) => !entry.catalogEntry),
            },
          ]
        : SOURCE_ORDER.map((source) => ({
            key: source,
            label: source === 'other' ? other : labels.source(source),
            rows: pluginRows.filter((entry) => entrySourceBucket(entry) === source),
          }));
    return buckets
      .filter(({ rows }) => rows.length > 0)
      .map(({ key, label, rows }) => (
        <InstalledSubgroup
          key={key}
          title={t('extensions.plugins.opsSections.categoryCount', { label, count: rows.length })}
        >
          {renderRows(rows)}
        </InstalledSubgroup>
      ));
  };

  return (
    <>
      {pluginRows.length > 0 && (
        <InstalledTypeSection title={t('extensions.plugins.opsSections.pluginsCategory')}>
          {renderPluginGroups()}
        </InstalledTypeSection>
      )}
      {appRows.length > 0 && (
        <InstalledTypeSection title={t('extensions.plugins.opsSections.appsCategory')}>
          {filter.status === 'all' && filter.groupBy === 'status'
            ? renderStatusGroups(appRows, 'app')
            : renderRows(appRows)}
        </InstalledTypeSection>
      )}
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
