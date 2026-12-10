import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCompositionQuery } from '@atd/ui/lib/ime';
import { useMemoryCreate } from '../memory/use-memory-create';
import { showErrorToast, showToast } from '../../components/toast-store';
import { ExtensionAppPage } from '../apps/app-extension-page';
import { useApps } from '../apps/use-apps';
import {
  useSettingsNavigation,
  useSettingsSectionExit,
  type SettingsExtensionItem,
} from '../settings/settings-navigation';
import type {
  SettingsAppsTarget,
  SettingsInstallReviewTarget,
} from '../settings/use-settings-section';
import type { PersonalCreateKind } from './extension-add-menu';
import { ExtensionItemRoute } from './extension-item-route';
import { ExtensionOverview } from './extension-overview';
import { PluginInstallPage } from './extension-plugin-install-page';
import { ExtensionPluginPage } from './extension-plugin-page';
import {
  DEFAULT_EXPLORE_FILTER,
  DEFAULT_INSTALLED_FILTER,
  type ExploreFilterState,
  type ExtensionBrowseMode,
  type InstalledFilterState,
} from './extension-filter-model';
import { useExtensionAiSession } from './use-extension-ai-session';
import { useExtensionRoute } from './use-extension-route';
import { useExtensions } from './use-extensions';
import { useMarketplaceCatalog } from './use-marketplace-catalog';
import { usePluginItemActions } from './use-plugin-item-actions';
import { usePluginLabels } from './use-plugin-labels';

/**
 * The Extensions settings section: plugins and what they contribute. The list, one plugin's page,
 * one item's page, one app's page, the install page and the Personal add forms replace each other
 * as pages of the section's history (`useExtensionRoute`); commands and memory open their own
 * sections. The search text survives visiting a page and returning, and resets with the history
 * when the section is left. `activeItem` is a link from another section to one item's page; each
 * link carries a new nonce and resets history to that page with its plugin's page behind it.
 * `activePlugin` is a link to one plugin's page (a plugin notice), and `activeReview` one to the
 * install review of a preview (`atd plugin push`) or catalog plugin (`atd://plugins/<slug>`); both
 * reset history to that page over the list because the window already confirmed leaving any
 * unsaved edits before switching. `activeApps` is a link to the list's Apps filter
 * (Settings › Apps), or to one app's page with that filter behind it (an app's "show in
 * Settings"). The filter, like the search, resets when the section is left.
 */
export function ServiceSettings({
  activeItem,
  activePlugin,
  activeReview,
  activeApps,
}: {
  activeItem?: (SettingsExtensionItem & { nonce: number }) | null;
  activePlugin?: { pluginId: string; nonce: number } | null;
  activeReview?: SettingsInstallReviewTarget | null;
  activeApps?: SettingsAppsTarget | null;
}) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  const navigateSection = useSettingsNavigation();
  const search = useCompositionQuery();
  const [mode, setMode] = useState<ExtensionBrowseMode>('explore');
  const [exploreFilter, setExploreFilter] = useState<ExploreFilterState>(DEFAULT_EXPLORE_FILTER);
  const [installedFilter, setInstalledFilter] =
    useState<InstalledFilterState>(DEFAULT_INSTALLED_FILTER);
  useSettingsSectionExit(() => {
    search.change('');
    setMode('explore');
    setExploreFilter(DEFAULT_EXPLORE_FILTER);
    setInstalledFilter(DEFAULT_INSTALLED_FILTER);
  });
  const extensions = useExtensions();
  const apps = useApps();
  const catalog = useMarketplaceCatalog();
  const { route, open, back, leave, replace, discard, reset, openItem } = useExtensionRoute(
    extensions,
    apps.apps,
    catalog.catalog ? catalog.plugins : null,
  );
  const [linked, setLinked] = useState(0);
  if (activeItem && activeItem.nonce !== linked) {
    setLinked(activeItem.nonce);
    const { pluginId, kind, name } = activeItem;
    openItem({ pluginId, kind, name });
  }
  const [linkedPlugin, setLinkedPlugin] = useState(0);
  if (activePlugin && activePlugin.nonce !== linkedPlugin) {
    setLinkedPlugin(activePlugin.nonce);
    reset({ level: 'plugin', pluginId: activePlugin.pluginId, nonce: activePlugin.nonce });
  }
  const [linkedReview, setLinkedReview] = useState(0);
  if (activeReview && activeReview.nonce !== linkedReview) {
    setLinkedReview(activeReview.nonce);
    reset(
      'previewId' in activeReview
        ? { level: 'install', previewId: activeReview.previewId, nonce: activeReview.nonce }
        : { level: 'plugin', pluginId: activeReview.installSlug, nonce: activeReview.nonce },
    );
  }
  const [linkedApps, setLinkedApps] = useState(0);
  if (activeApps && activeApps.nonce !== linkedApps) {
    setLinkedApps(activeApps.nonce);
    setMode('installed');
    setInstalledFilter({ ...DEFAULT_INSTALLED_FILTER, kind: 'apps' });
    if (activeApps.appId) reset({ level: 'app', appId: activeApps.appId });
    else reset();
  }
  // An app deleted while its page is shown, here or elsewhere, leaves the page.
  if (route.level === 'app' && apps.apps && !apps.apps.some(({ id }) => id === route.appId))
    discard();
  // A page's Cancel steps back through `back`, which first asks about an editor's unsaved changes.
  // A save, delete or uninstall leaves through `close` once it finishes: never asked, and only if
  // that page is still shown.
  const close = () => leave(route);
  const actions = usePluginItemActions(extensions);
  const startAi = useExtensionAiSession(extensions.skills.skills?.skills ?? []);
  const memoryCreate = useMemoryCreate();
  const { connected, locked, pluginMutations } = extensions;

  function create(kind: PersonalCreateKind) {
    if (kind === 'command') navigateSection('commands');
    else if (kind === 'memory') memoryCreate.start(null);
    else if (kind === 'skill' || kind === 'plugin') void startAi(kind, null);
    else if (kind === 'app') void window.desktop?.apps?.createInPanel().catch(showErrorToast);
    else open({ level: 'create', kind });
  }

  function updateExploreFilter(patch: Partial<ExploreFilterState>) {
    setExploreFilter((current) => ({ ...current, ...patch }));
  }

  function updateInstalledFilter(patch: Partial<InstalledFilterState>) {
    setInstalledFilter((current) => {
      const nextKind = patch.kind ?? current.kind;
      const nextStatus = nextKind === 'workspace' ? 'all' : (patch.status ?? current.status);
      return { ...current, ...patch, kind: nextKind, status: nextStatus };
    });
  }

  switch (route.level) {
    case 'list':
      return (
        <ExtensionOverview
          extensions={extensions}
          search={search}
          actions={actions}
          mode={mode}
          onModeChange={setMode}
          exploreFilter={exploreFilter}
          onExploreFilterChange={updateExploreFilter}
          onResetExploreFilters={() => setExploreFilter(DEFAULT_EXPLORE_FILTER)}
          installedFilter={installedFilter}
          onInstalledFilterChange={updateInstalledFilter}
          onResetInstalledFilters={() => setInstalledFilter(DEFAULT_INSTALLED_FILTER)}
          onOpenApp={(appId) => open({ level: 'app', appId })}
          onOpenPlugin={(pluginId, focus) =>
            open({ level: 'plugin', pluginId, ...(focus ? { focus } : {}) })
          }
          onOpenItem={(pluginId, kind, name) => openItem({ pluginId, kind, name })}
          onInstall={() => open({ level: 'install' })}
          onUpdate={(updateOf) => open({ level: 'install', updateOf })}
          onCreate={create}
        />
      );
    case 'install': {
      const target = route.updateOf
        ? extensions.plugins.plugins?.find((plugin) => plugin.id === route.updateOf)
        : undefined;
      return (
        <PluginInstallPage
          key={
            route.updateOf
              ? `update:${route.updateOf}`
              : route.previewId
                ? `preview:${route.previewId}:${route.nonce ?? ''}`
                : route.installSlug
                  ? `install:${route.installSlug}:${route.nonce ?? ''}`
                  : ''
          }
          updateOf={route.updateOf}
          updateName={target ? labels.name(target) : undefined}
          targetPlugin={target}
          previewOf={route.previewId}
          installOf={route.installSlug}
          connected={connected}
          busy={locked}
          onBack={back}
          onPreview={pluginMutations.preview}
          onPreviewUpdate={pluginMutations.previewUpdate}
          onReadPreview={pluginMutations.readPreview}
          onInstall={async (previewId, isUpdate) => {
            const result = await pluginMutations.install(previewId);
            if (!result.ok) return result;
            const { plugin } = result.value;
            const name = labels.name(plugin);
            showToast({
              kind: 'info',
              text:
                route.updateOf || isUpdate
                  ? t('extensions.plugins.install.updated', { name })
                  : t('extensions.plugins.install.installed', { name }),
            });
            replace({ level: 'plugin', pluginId: plugin.id }, route);
            return result;
          }}
        />
      );
    }
    case 'plugin':
      return (
        <ExtensionPluginPage
          key={`${route.pluginId}:${route.nonce ?? ''}`}
          pluginId={route.pluginId}
          focus={route.focus}
          extensions={extensions}
          actions={actions}
          onBack={close}
          onOpenItem={(kind, name) => open({ level: 'item', pluginId: route.pluginId, kind, name })}
          onUpdate={() => open({ level: 'install', updateOf: route.pluginId })}
          onOpenApp={() => open({ level: 'app', appId: route.pluginId })}
        />
      );
    case 'app':
      return (
        <ExtensionAppPage
          key={route.appId}
          appId={route.appId}
          apps={apps.apps}
          error={apps.error}
          onRetry={apps.retry}
          onOpenPlugin={() => open({ level: 'plugin', pluginId: route.appId })}
        />
      );
    case 'item':
    case 'create':
      return (
        <ExtensionItemRoute
          route={route}
          extensions={extensions}
          onBack={back}
          onLeave={close}
          onOpenItem={openItem}
          onStartAi={(kind, target) => void startAi(kind, target)}
        />
      );
    default: {
      const _exhaustive: never = route;
      return _exhaustive;
    }
  }
}
