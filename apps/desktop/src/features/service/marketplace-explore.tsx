import { useMemo, useState, type ReactNode } from 'react';
import { Blocks, Info, Search, Unplug, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry } from '@atd/agent-contracts';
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
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import { showErrorToast, showToast } from '../../components/toast-store';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { ExtensionLoadError } from './extension-detail-fields';
import type { ExploreShelfFilter } from './extension-filter-model';
import { serviceApi } from './extension-writes';
import { MarketplaceShelf, MarketplaceShelfPlaceholder } from './marketplace-shelf';
import { PluginUninstallDialog } from './plugin-card';
import { asInstallPreview } from './plugin-rows';
import {
  groupMarketplaceShelves,
  MARKETPLACE_CATALOG_KEY,
  pickMarketplaceText,
  rankMarketplaceEntries,
  useMarketplaceCatalog,
} from './use-marketplace-catalog';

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
 * The Explore view of Settings › Extensions (Figma `5164:1050`): cached/offline notice banner,
 * real-time search across title/tagline/summary/id, category and hide-installed filtering, featured
 * shelves with `+ See N more` expansion, zero-modal instant add, and empty filter/search recovery.
 */
export function MarketplaceExplore({
  query,
  shelf,
  hideInstalled,
  connected,
  onShelfChange,
  onResetFilters,
  onClearSearch,
  onOpenPlugin,
  onReviewInstall,
  onUninstallPlugin,
}: {
  query: string;
  shelf: ExploreShelfFilter;
  hideInstalled: boolean;
  connected: boolean;
  onShelfChange: (shelf: ExploreShelfFilter) => void;
  onResetFilters: () => void;
  onClearSearch: () => void;
  onOpenPlugin: (pluginId: string) => void;
  onReviewInstall: (pluginId: string) => void;
  onUninstallPlugin: (pluginId: string) => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation('settings');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const catalog = useMarketplaceCatalog();
  const [installingIds, setInstallingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [uninstalling, setUninstalling] = useState<{ id: string; name: string } | null>(null);

  const trimmedQuery = query.trim();
  const searching = trimmedQuery.length > 0;

  const matchingAll = useMemo(
    () => rankMarketplaceEntries(catalog.plugins, trimmedQuery, language),
    [catalog.plugins, trimmedQuery, language],
  );

  const visibleEntries = useMemo(
    () =>
      matchingAll.filter(
        ({ entry }) =>
          (!hideInstalled || !entry.installed) && (shelf === 'all' || entry.category === shelf),
      ),
    [matchingAll, hideInstalled, shelf],
  );

  const hasOtherCategoryMatches = useMemo(
    () => shelf !== 'all' && matchingAll.some(({ entry }) => !hideInstalled || !entry.installed),
    [matchingAll, hideInstalled, shelf],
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
            {hasOtherCategoryMatches ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onShelfChange('all')}
              >
                {t('extensions.marketplace.searchAllCategories')}
              </Button>
            ) : null}
            {hideInstalled ? (
              <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
                {t('extensions.filter.resetFilters')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={onClearSearch}>
              {t('extensions.clearSearch')}
            </Button>
          </>
        }
      />
    );
  } else if (!visibleEntries.length && shelf !== 'all' && !hideInstalled) {
    body = (
      <ExploreEmpty
        icon={<Blocks />}
        title={t('extensions.marketplace.emptyShelfTitle', {
          category: t(`extensions.marketplace.shelves.${shelf}`),
        })}
        description={t('extensions.marketplace.emptyShelfDescription')}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => onShelfChange('all')}>
            {t('extensions.marketplace.shelves.all')}
          </Button>
        }
      />
    );
  } else if (!visibleEntries.length && (shelf !== 'all' || hideInstalled)) {
    body = (
      <ExploreEmpty
        icon={<Blocks />}
        title={t('extensions.marketplace.noFilteredMatchesTitle')}
        description={t('extensions.marketplace.noFilteredMatchesDescription')}
        actions={
          <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
            {t('extensions.filter.resetFilters')}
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
        {groupedShelves.map(({ category, items }) => (
          <MarketplaceShelf
            key={category}
            title={t(`extensions.marketplace.shelves.${category}`)}
            items={items}
            showAll={searching || shelf !== 'all' || hideInstalled}
            showTitle={shelf === 'all'}
            searching={searching}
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
      <div className="settings-extension-body">
        <ScrollArea
          className="settings-extension-scroll settings-page-scroll"
          viewportClassName="[&>div]:flex! [&>div]:flex-col [&>div]:min-h-full"
          gutter="none"
          scrollShadow
        >
          <div className="settings-extension-list">{body}</div>
        </ScrollArea>
      </div>
      <PluginUninstallDialog
        name={uninstalling?.name ?? null}
        onCancel={() => setUninstalling(null)}
        onConfirm={handleUninstallConfirm}
      />
    </>
  );
}
