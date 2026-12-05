import { AppWindow, SearchX, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { matchFields, type FieldsMatch } from '@atd/ui/lib/fuzzy-match';
import { ListCardGridPlaceholder } from '../../components/list-card';
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import { showErrorToast } from '../../components/toast-store';
import { appsBridge } from '../apps/use-apps';
import { usePinDrag } from '../apps/use-pin-drag';
import { ExtensionLoadError } from './extension-detail-fields';
import { ExtensionGroup } from './extension-group';
import { PluginCard } from './plugin-card';
import { listedApp, type PluginListApp } from './plugin-list-app-labels';
import { PluginAppMenu } from './plugin-list-app-menu';
import type { PluginListApps } from './plugin-list-apps-state';

/**
 * One app as a plugin card (`PluginCard` with `app`), in either tab: its menu runs the app's own
 * actions (Open the window through `userApp.open`, Edit in the task that builds it, Revert to the
 * version before the current one, Delete with its window data), and dragging the card out of the
 * window pins the app to the desktop. The card and View details open the app's page. The app
 * comes from `/v1/apps` (`listedApp`), or from its plugin until that list answers.
 */
export function PluginAppCard({
  app,
  plugin,
  controls,
  match = null,
  connected,
  pluginBusy,
  onShow,
  onEnabled,
}: {
  app: PluginListApp;
  /** The app's plugin once it is one and the plugin list has it. */
  plugin: PluginSummary | null;
  controls: PluginListApps['controls'];
  match?: FieldsMatch<'name' | 'description'> | null;
  connected: boolean;
  /** A plugin write for the app's plugin is running. */
  pluginBusy: boolean;
  onShow: () => void;
  onEnabled: (enabled: boolean) => void;
}) {
  const { actions, confirmations, pins } = controls;
  const busy = actions.busy.has(app.id);
  const gesture = usePinDrag(busy ? undefined : () => pins.dragOut(app));
  const named = { id: app.id, name: app.name };
  const menu = (
    <PluginAppMenu
      version={app.version}
      locked={busy}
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
    <PluginCard
      plugin={plugin}
      app={{ ...app, menu, gesture }}
      match={match}
      connected={connected}
      busy={busy || pluginBusy}
      onOpen={onShow}
      onEnabled={onEnabled}
    />
  );
}

/**
 * The Apps filter's list: every app the agent built, most recently updated first, under the
 * section the All filter lists them in, matching the search by name and description. Before the
 * first read, and while the other Extensions lists are still on theirs (`reading`, so the apps
 * show with the filter tabs), it holds placeholder cards; a failed read says why with Try again;
 * without apps it leads to Create app in the panel, and without matches to clearing the search.
 */
export function PluginListAppsList({
  apps,
  reading,
  plugins,
  query,
  connected,
  busyPluginId,
  onShow,
  onEnabled,
  onClearSearch,
}: {
  apps: PluginListApps;
  /** The Extensions lists are still on their first read; the filter tabs wait for them too. */
  reading: boolean;
  /** The plugin list, for the plugins migrated apps became. */
  plugins: readonly PluginSummary[];
  query: string;
  connected: boolean;
  busyPluginId: string | null;
  onShow: (appId: string) => void;
  onEnabled: (appId: string, enabled: boolean) => void;
  onClearSearch: () => void;
}) {
  const { t } = useTranslation('apps');
  const { t: tSettings } = useTranslation('settings');
  const section = tSettings('extensions.plugins.sections.personal');
  if (apps.error !== null && !apps.apps)
    return <ExtensionLoadError message={apps.error} onRetry={apps.retry} />;
  if (!apps.apps || reading)
    return (
      <LoadingPlaceholder label={t('panel.loading')}>
        <ListCardGridPlaceholder />
      </LoadingPlaceholder>
    );
  const searching = Boolean(query.trim());
  const shown = apps.apps.flatMap((app) => {
    const match = searching
      ? matchFields(query, { name: app.name, description: app.description || undefined })
      : null;
    return !searching || match ? [{ app, match }] : [];
  });
  if (!shown.length)
    return (
      <ExtensionGroup
        title={section}
        showTitle={false}
        loading={false}
        hasRows={false}
        empty={searching ? t('settings.noMatches', { query: query.trim() }) : t('panel.empty')}
        {...(searching ? {} : { emptyDescription: t('settings.emptyDescription') })}
        emptyIcon={searching ? <SearchX /> : <AppWindow />}
        emptyAction={
          searching ? (
            <Button type="button" variant="outline" size="sm" onClick={onClearSearch}>
              {t('settings.clearSearch')}
            </Button>
          ) : (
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
          )
        }
      />
    );
  return (
    <ExtensionGroup title={section} empty="" loading={false} hasRows cards>
      {shown.map(({ app, match }) => (
        <PluginAppCard
          key={app.id}
          app={listedApp(app)}
          plugin={plugins.find((plugin) => plugin.id === app.id) ?? null}
          controls={apps.controls}
          match={match}
          connected={connected}
          pluginBusy={busyPluginId === app.id}
          onShow={() => onShow(app.id)}
          onEnabled={(enabled) => onEnabled(app.id, enabled)}
        />
      ))}
    </ExtensionGroup>
  );
}
