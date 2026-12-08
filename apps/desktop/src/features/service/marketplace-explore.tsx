import { useMemo, useState, type ReactNode } from 'react';
import { Blocks, Info, Search, Unplug, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  MARKETPLACE_CATEGORIES,
  type MarketplaceCatalogEntry,
  type MarketplaceCategory,
} from '@atd/agent-contracts';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@atd/ui/components/alert';
import { Button } from '@atd/ui/components/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@atd/ui/components/empty';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@atd/ui/components/tabs';
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import { TabStrip } from '../../components/tab-strip';
import { showErrorToast, showToast } from '../../components/toast-store';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { ExtensionLoadError } from './extension-detail-fields';
import { serviceApi } from './extension-writes';
import { MarketplaceShelf, MarketplaceShelfPlaceholder } from './marketplace-shelf';
import { PluginUninstallDialog } from './plugin-card';
import { asInstallPreview } from './plugin-rows';
import {
  groupMarketplaceShelves,
  MARKETPLACE_CATALOG_KEY,
  matchesMarketplaceQuery,
  pickMarketplaceText,
  useMarketplaceCatalog,
} from './use-marketplace-catalog';

export type ExtensionBrowseMode = 'explore' | 'installed';

type MarketplaceShelfFilter = 'all' | MarketplaceCategory;

const SHELF_TABS: readonly MarketplaceShelfFilter[] = ['all', ...MARKETPLACE_CATEGORIES];

function ExploreEmpty({
  icon,
  title,
  description,
  actions,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="settings-extension-empty">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">{icon}</EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
        {actions ? (
          <EmptyContent className="flex-row flex-wrap justify-center">{actions}</EmptyContent>
        ) : null}
      </Empty>
    </div>
  );
}

/**
 * Top-level `Explore | Installed` browse mode toggle (`App / Marketplace navigation · Rhea`,
 * Figma `5161:28`). Uses the Rhea `TabsList` height (`h-8`) so it sits flush beside the search
 * field and Add button in `SettingsHeading`.
 */
export function ExtensionBrowseModeToggle({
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
 * The Explore view of Settings › Extensions (Figma `5164:1050`): 8-shelf category `TabStrip`,
 * cached/offline notice banner, real-time search across title/tagline/summary/id, featured shelves
 * with `+ See N more` expansion, zero-modal instant add, and empty search recovery.
 */
export function MarketplaceExplore({
  query,
  connected,
  onClearSearch,
  onOpenPlugin,
  onReviewInstall,
  onUninstallPlugin,
}: {
  query: string;
  connected: boolean;
  onClearSearch: () => void;
  onOpenPlugin: (pluginId: string) => void;
  onReviewInstall: (pluginId: string) => void;
  onUninstallPlugin: (pluginId: string) => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation('settings');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const catalog = useMarketplaceCatalog();
  const [shelf, setShelf] = useState<MarketplaceShelfFilter>('all');
  const [installingIds, setInstallingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [uninstalling, setUninstalling] = useState<{ id: string; name: string } | null>(null);

  const trimmedQuery = query.trim();
  const searching = trimmedQuery.length > 0;

  const matchingAll = useMemo(
    () => catalog.plugins.filter((entry) => matchesMarketplaceQuery(entry, trimmedQuery)),
    [catalog.plugins, trimmedQuery],
  );

  const visibleEntries = useMemo(
    () => (shelf === 'all' ? matchingAll : matchingAll.filter((entry) => entry.category === shelf)),
    [matchingAll, shelf],
  );

  const groupedShelves = useMemo(() => groupMarketplaceShelves(visibleEntries), [visibleEntries]);

  async function handleInstantAdd(entry: MarketplaceCatalogEntry) {
    if (installingIds.has(entry.id)) return;
    setInstallingIds((current) => new Set(current).add(entry.id));
    try {
      const preview = asInstallPreview(
        await serviceApi().previewPlugin({ kind: 'catalog', id: entry.id }),
      );
      if (
        preview.plugin.atd?.runtime !== undefined ||
        preview.review.capabilities.length > 0 ||
        preview.review.hooks.length > 0 ||
        preview.review.stdio.length > 0
      ) {
        onReviewInstall(entry.id);
        return;
      }
      await serviceApi().installPlugin(preview.previewId, true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: MARKETPLACE_CATALOG_KEY }),
        queryClient.invalidateQueries({ queryKey: bridgeKeys.serviceLists }),
      ]);
      showToast({
        kind: 'info',
        text: t('extensions.marketplace.addedToast', {
          name: pickMarketplaceText(entry.title, language),
        }),
      });
    } catch (error) {
      showErrorToast(error);
    } finally {
      setInstallingIds((current) => {
        const next = new Set(current);
        next.delete(entry.id);
        return next;
      });
    }
  }

  function handleUninstallConfirm() {
    const target = uninstalling;
    setUninstalling(null);
    if (!target) return;
    void onUninstallPlugin(target.id).then((ok) => {
      if (!ok) return;
      void queryClient.invalidateQueries({ queryKey: MARKETPLACE_CATALOG_KEY });
      showToast({
        kind: 'info',
        text: t('extensions.plugins.uninstalled', { name: target.name }),
      });
    });
  }

  const notice =
    catalog.offline || catalog.stale ? (
      <Alert>
        {catalog.offline ? <WifiOff aria-hidden /> : <Info aria-hidden />}
        <AlertTitle>
          {catalog.offline
            ? t('extensions.marketplace.offlineTitle')
            : t('extensions.marketplace.staleTitle')}
        </AlertTitle>
        <AlertDescription>
          {catalog.offline
            ? t('extensions.marketplace.offlineDescription')
            : t('extensions.marketplace.staleDescription')}
        </AlertDescription>
        <AlertAction>
          <Button type="button" variant="outline" size="sm" onClick={catalog.refresh}>
            {t('extensions.retry')}
          </Button>
        </AlertAction>
      </Alert>
    ) : null;

  let body: ReactNode;
  if (!connected && !catalog.plugins.length) {
    body = (
      <ExploreEmpty
        icon={<Unplug />}
        title={t('extensions.plugins.disconnectedTitle')}
        description={t('extensions.marketplace.disconnectedDescription')}
      />
    );
  } else if (catalog.loading && !catalog.plugins.length) {
    body = (
      <LoadingPlaceholder label={t('extensions.marketplace.loading')}>
        <MarketplaceShelfPlaceholder />
      </LoadingPlaceholder>
    );
  } else if (catalog.error && !catalog.plugins.length) {
    body = (
      <ExtensionLoadError
        message={t('extensions.marketplace.loadFailed', { message: catalog.error })}
        onRetry={catalog.refresh}
      />
    );
  } else if (!catalog.plugins.length) {
    body = (
      <ExploreEmpty
        icon={<Blocks />}
        title={t('extensions.marketplace.emptyTitle')}
        description={t('extensions.marketplace.emptyDescription')}
      />
    );
  } else if (!visibleEntries.length && searching) {
    body = (
      <ExploreEmpty
        icon={<Search />}
        title={t('extensions.marketplace.noMatchesTitle', { query: trimmedQuery })}
        description={t('extensions.marketplace.noMatchesDescription')}
        actions={
          <>
            {shelf !== 'all' && matchingAll.length > 0 ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setShelf('all')}>
                {t('extensions.marketplace.searchAllCategories')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={onClearSearch}>
              {t('extensions.clearSearch')}
            </Button>
          </>
        }
      />
    );
  } else if (!visibleEntries.length && shelf !== 'all') {
    body = (
      <ExploreEmpty
        icon={<Blocks />}
        title={t('extensions.marketplace.emptyShelfTitle', {
          category: t(`extensions.marketplace.shelves.${shelf}`),
        })}
        description={t('extensions.marketplace.emptyShelfDescription')}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => setShelf('all')}>
            {t('extensions.marketplace.shelves.all')}
          </Button>
        }
      />
    );
  } else {
    body = (
      <>
        {catalog.error ? (
          <ExtensionLoadError
            message={t('extensions.marketplace.loadFailed', { message: catalog.error })}
            onRetry={catalog.refresh}
          />
        ) : null}
        {notice}
        {groupedShelves.map(({ category, entries }) => (
          <MarketplaceShelf
            key={category}
            title={t(`extensions.marketplace.shelves.${category}`)}
            entries={entries}
            showAll={searching || shelf !== 'all'}
            showTitle={shelf === 'all'}
            connected={connected}
            installingIds={installingIds}
            onInstantAdd={(entry) => void handleInstantAdd(entry)}
            onOpenPlugin={onOpenPlugin}
            onReviewInstall={onReviewInstall}
            onUninstall={(id, name) => setUninstalling({ id, name })}
          />
        ))}
      </>
    );
  }

  return (
    <>
      <Tabs
        value={shelf}
        onValueChange={(value) => {
          const next = SHELF_TABS.find((entry) => entry === value);
          if (next) setShelf(next);
        }}
        className="settings-extension-body gap-4"
      >
        <TabStrip label={t('extensions.marketplace.shelvesLabel')} className="shrink-0">
          {SHELF_TABS.map((value) => (
            <TabsTrigger key={value} value={value} className="flex-none px-2.5">
              {t(`extensions.marketplace.shelves.${value}`)}
            </TabsTrigger>
          ))}
        </TabStrip>
        <TabsContent value={shelf} className="flex min-h-0 min-w-0 flex-col">
          <ScrollArea
            className="settings-extension-scroll settings-page-scroll"
            viewportClassName="[&>div]:flex! [&>div]:flex-col [&>div]:min-h-full"
            gutter="none"
            scrollShadow
          >
            <div className="settings-extension-list">{body}</div>
          </ScrollArea>
        </TabsContent>
      </Tabs>
      <PluginUninstallDialog
        name={uninstalling?.name ?? null}
        onCancel={() => setUninstalling(null)}
        onConfirm={handleUninstallConfirm}
      />
    </>
  );
}
