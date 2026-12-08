import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tabs, TabsList, TabsTrigger } from '@atd/ui/components/tabs';
import type { useCompositionQuery } from '@atd/ui/lib/ime';
import { SettingsHeading } from '../settings/settings-heading';
import { useSettingsSectionExit } from '../settings/settings-navigation';
import { SettingsSearchField } from '../settings/settings-search-field';
import { ExtensionAddMenu, type PersonalCreateKind } from './extension-add-menu';
import { ExtensionInstalledView } from './extension-installed-view';
import { MarketplaceExplore } from './marketplace-explore';
import { usePluginListApps } from './plugin-list-apps-state';
import type { PluginListFilter } from './plugin-list-filter';
import type { ExtensionItemKind } from './use-extension-route';
import type { Extensions } from './use-extensions';
import type { PluginItemActions } from './use-plugin-item-actions';

type ExtensionBrowseMode = 'explore' | 'installed';

/**
 * Top-level `Explore | Installed` browse mode toggle (`App / Marketplace navigation · Rhea`,
 * Figma `5161:28`). Uses the Rhea `TabsList` height (`h-8`) so it sits flush beside the search
 * field and Add button in `SettingsHeading`.
 */
function ExtensionBrowseModeToggle({
  mode,
  onChange,
}: {
  mode: ExtensionBrowseMode;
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
          {t('extensions.marketplace.installedTab')}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

/**
 * The Extensions overview: a shared heading with the `Explore | Installed` browse mode toggle,
 * search field, and Add menu, switching between the official marketplace shelves
 * (`MarketplaceExplore`) and the installed plugin/item/app lists (`ExtensionInstalledView`).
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
  onInstall: (installSlug?: string) => void;
  onUpdate: (id: string) => void;
  onCreate: (kind: PersonalCreateKind) => void;
}) {
  const { t } = useTranslation('settings');
  const { t: tApps } = useTranslation('apps');
  const { connected, plugins, busy, pluginMutations } = extensions;
  const apps = usePluginListApps();
  const searchRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<ExtensionBrowseMode>(() =>
    filter === 'all' ? 'explore' : 'installed',
  );
  const [prevFilter, setPrevFilter] = useState(filter);
  if (filter !== prevFilter) {
    setPrevFilter(filter);
    if (filter !== 'all') setMode('installed');
  }
  useSettingsSectionExit(() => setMode('explore'));

  const list = plugins.plugins ?? [];
  const clearSearch = () => {
    search.change('');
    searchRef.current?.focus();
  };

  return (
    <section className="settings-extension-settings" aria-label={t('extensions.title')}>
      <SettingsHeading
        title={t('extensions.title')}
        description={
          mode === 'explore'
            ? t('extensions.marketplace.description')
            : t('extensions.plugins.description')
        }
      >
        <ExtensionBrowseModeToggle mode={mode} onChange={setMode} />
        <SettingsSearchField
          search={search}
          ref={searchRef}
          aria-label={
            mode === 'explore'
              ? t('extensions.marketplace.searchLabel')
              : filter === 'apps'
                ? tApps('settings.searchLabel')
                : t('extensions.searchLabel')
          }
          placeholder={
            mode === 'explore'
              ? t('extensions.marketplace.searchPlaceholder')
              : filter === 'apps'
                ? tApps('settings.searchPlaceholder')
                : t('extensions.plugins.searchPlaceholder')
          }
          disabled={
            mode === 'explore' ? false : filter === 'apps' ? !apps.apps?.length : !list.length
          }
        />
        <ExtensionAddMenu
          disabled={!connected || busy !== null}
          onInstall={() => onInstall()}
          onCreate={onCreate}
        />
      </SettingsHeading>
      {mode === 'explore' ? (
        <MarketplaceExplore
          query={search.query}
          connected={connected}
          onClearSearch={clearSearch}
          onOpenPlugin={(id) => onOpenPlugin(id)}
          onReviewInstall={(slug) => onInstall(slug)}
          onUninstallPlugin={pluginMutations.uninstall}
        />
      ) : (
        <ExtensionInstalledView
          extensions={extensions}
          apps={apps}
          query={search.query}
          actions={actions}
          filter={filter}
          onFilterChange={onFilterChange}
          onClearSearch={clearSearch}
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
