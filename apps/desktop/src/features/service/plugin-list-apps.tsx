import { AppWindow, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { HighlightedText } from '@atd/ui/components/highlighted-text';
import { matchFields, type FieldsMatch } from '@atd/ui/lib/fuzzy-match';
import { cn } from '@atd/ui/lib/utils';
import { ItemContextMenu } from '../../components/item-menu';
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import '../../components/open-row.css';
import { showErrorToast } from '../../components/toast-store';
import { AppIcon } from '../apps/app-icon';
import { appsBridge } from '../apps/use-apps';
import { usePinDrag } from '../apps/use-pin-drag';
import { ExtensionLoadError } from './extension-detail-fields';
import {
  resolveAppAttention,
  type ExtensionAttention,
  type InstalledStatusFilter,
} from './extension-filter-model';
import { ExtensionGroup } from './extension-group';
import { ExtensionOpsGroup, ExtensionOpsPlaceholder } from './extension-ops-row';
import type { ExtensionMcpRow } from './extension-rows';
import { OpsRowSwitch, OpsStatusIndicator } from './plugin-card';
import { listedApp, usePluginAppLabels, type PluginListApp } from './plugin-list-app-labels';
import { PluginAppMenu, PluginAppMore } from './plugin-list-app-menu';
import type { PluginListApps } from './plugin-list-apps-state';
import { PluginListFilteredEmpty } from './plugin-list-states';

/**
 * Calm macOS operations row for a user app (migrated or unmigrated). Preserves the `usePinDrag`
 * gesture on `.open-row-button` so dragging out to pin to the desktop still works, and shares
 * `PluginAppMenu` between More and right-click `ItemContextMenu`.
 */
export function ExtensionAppOpsRow({
  app,
  plugin,
  attention,
  controls,
  match = null,
  connected,
  pluginBusy,
  onShow,
  onEnabled,
}: {
  app: PluginListApp;
  plugin: PluginSummary | null;
  attention: ExtensionAttention | null;
  controls: PluginListApps['controls'];
  match?: FieldsMatch<'name' | 'description'> | null;
  connected: boolean;
  pluginBusy: boolean;
  onShow: () => void;
  onEnabled: (enabled: boolean) => void;
}) {
  const { t } = useTranslation('settings');
  const { t: tApps } = useTranslation('apps');
  const { actions, confirmations, pins } = controls;
  const appBusy = actions.busy.has(app.id);
  const busy = appBusy || pluginBusy;
  const gesture = usePinDrag(appBusy ? undefined : () => pins.dragOut(app));
  const named = { id: app.id, name: app.name };
  const dimmed = Boolean(plugin?.toggleable && app.migrated && !plugin.enabled);
  const menu = (
    <PluginAppMenu
      version={app.version}
      locked={appBusy}
      onOpen={() => void actions.open(app.id)}
      onDetails={onShow}
      onEdit={() =>
        void actions.edit(app.id).then((taskId) => {
          if (taskId) void appsBridge().showTask(taskId);
        })
      }
      onRevert={() => confirmations.confirmRevert(named, app.version - 1)}
      onDelete={() => confirmations.confirmDelete(named)}
    />
  );

  return (
    <ItemContextMenu menu={menu}>
      <li className="extension-ops-row open-row" aria-busy={busy || undefined}>
        <button
          {...gesture}
          type="button"
          className="open-row-button"
          aria-label={t('extensions.viewDetailsFor', { name: app.name })}
          onClick={onShow}
        />
        {app.revision !== null ? (
          <AppIcon appId={app.id} revision={app.revision} size="default" className="rounded-lg" />
        ) : (
          <span className="extension-entity-tile" aria-hidden>
            <AppWindow />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn('truncate text-sm font-medium', dimmed && 'opacity-55')}
              title={app.name}
            >
              <HighlightedText text={app.name} ranges={match?.ranges.name} />
            </span>
            {!app.migrated ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-xs text-status-amber">
                <span className="extension-status-dot" data-tone="amber" aria-hidden />
                {app.waiting
                  ? `${tApps('extensions.migrationNotFinished')} · ${tApps('settings.waiting')}`
                  : tApps('extensions.migrationNotFinished')}
              </span>
            ) : (
              <OpsStatusIndicator attention={attention} />
            )}
          </div>
          <p
            className={cn('mt-0.5 truncate text-xs text-muted-foreground', dimmed && 'opacity-50')}
            title={app.description || undefined}
          >
            {app.description ? (
              <HighlightedText text={app.description} ranges={match?.ranges.description} />
            ) : (
              t('extensions.detailNoDescription')
            )}
          </p>
        </div>
        <div data-slot="item-actions" className="flex shrink-0 items-center gap-2">
          {plugin?.toggleable && app.migrated ? (
            <OpsRowSwitch
              name={app.name}
              enabled={plugin.enabled}
              disabled={!connected || !plugin.enableable}
              pending={busy}
              onEnabledChange={onEnabled}
            />
          ) : null}
          <span className="extension-row-more inline-flex">
            <PluginAppMore name={app.name} menu={menu} />
          </span>
        </div>
      </li>
    </ItemContextMenu>
  );
}

function matchesAppStatus(
  status: InstalledStatusFilter,
  enabled: boolean,
  attention: ExtensionAttention | null,
): boolean {
  switch (status) {
    case 'all':
      return true;
    case 'attention':
      return attention !== null;
    case 'enabled':
      return enabled;
    case 'disabled':
      return !enabled;
    case 'updates':
      return false;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/**
 * The Apps filter view: every user app rendered as a calm operations row inside
 * `ExtensionOpsGroup`, filterable by search query and status, preserving the `Create app` CTA when
 * the user has no apps yet.
 */
export function PluginListAppsList({
  apps,
  reading,
  plugins,
  mcpRows,
  status,
  query,
  hasActiveFilters,
  connected,
  busyPluginId,
  onShow,
  onEnabled,
  onClearSearch,
  onResetFilters,
  onJumpToExplore,
}: {
  apps: PluginListApps;
  reading: boolean;
  plugins: readonly PluginSummary[];
  mcpRows: readonly ExtensionMcpRow[];
  status: InstalledStatusFilter;
  query: string;
  hasActiveFilters: boolean;
  connected: boolean;
  busyPluginId: string | null;
  onShow: (appId: string) => void;
  onEnabled: (appId: string, enabled: boolean) => void;
  onClearSearch: () => void;
  onResetFilters: () => void;
  onJumpToExplore: () => void;
}) {
  const { t } = useTranslation('apps');
  const { t: tSettings } = useTranslation('settings');
  const appLabels = usePluginAppLabels();
  const section = tSettings('extensions.plugins.opsSections.appsCategory');
  if (apps.error !== null && !apps.apps)
    return <ExtensionLoadError message={apps.error} onRetry={apps.retry} />;
  if (!apps.apps || reading)
    return (
      <LoadingPlaceholder label={t('panel.loading')}>
        <ExtensionOpsPlaceholder />
      </LoadingPlaceholder>
    );

  const searching = Boolean(query.trim());
  const pluginById = new Map(plugins.map((plugin) => [plugin.id, plugin]));
  const seenIds = new Set<string>();
  const mergedApps: Array<{ app: PluginListApp; plugin: PluginSummary | null }> = [];
  for (const raw of apps.apps) {
    seenIds.add(raw.id);
    mergedApps.push({ app: listedApp(raw), plugin: pluginById.get(raw.id) ?? null });
  }
  for (const plugin of plugins) {
    if (!plugin.app || seenIds.has(plugin.id)) continue;
    seenIds.add(plugin.id);
    mergedApps.push({ app: appLabels.pluginApp(plugin, plugin.app), plugin });
  }

  const shown = mergedApps.flatMap(({ app, plugin }) => {
    const attention = resolveAppAttention(app, plugin, mcpRows);
    const enabled = plugin ? plugin.enabled : true;
    if (!matchesAppStatus(status, enabled, attention)) return [];
    const match = searching
      ? matchFields(query, { name: app.name, description: app.description || undefined })
      : null;
    return !searching || match ? [{ app, plugin, attention, match }] : [];
  });

  if (!shown.length) {
    if (!mergedApps.length && status === 'all' && !searching) {
      return (
        <ExtensionGroup
          title={section}
          showTitle={false}
          loading={false}
          hasRows={false}
          empty={t('panel.empty')}
          emptyDescription={t('settings.emptyDescription')}
          emptyIcon={<AppWindow />}
          emptyAction={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!window.desktop?.apps}
              onClick={() => void window.desktop?.apps?.createInPanel().catch(showErrorToast)}
            >
              <Sparkles data-icon="inline-start" />
              {t('panel.create')}
            </Button>
          }
        />
      );
    }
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

  return (
    <section className="settings-extension-group" aria-label={section}>
      <ExtensionOpsGroup>
        {shown.map(({ app, plugin, attention, match }) => (
          <ExtensionAppOpsRow
            key={app.id}
            app={app}
            plugin={plugin}
            attention={attention}
            controls={apps.controls}
            match={match}
            connected={connected}
            pluginBusy={busyPluginId === app.id}
            onShow={() => onShow(app.id)}
            onEnabled={(enabled) => onEnabled(app.id, enabled)}
          />
        ))}
      </ExtensionOpsGroup>
    </section>
  );
}
