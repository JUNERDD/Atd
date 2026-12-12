import { useDeferredValue, useMemo, useState, type ReactNode } from 'react';
import { Blocks, Info, Search, Unplug, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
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
import { showToast } from '../../components/toast-store';
import { queryClient } from '../../lib/query-client';
import { ExtensionLoadError } from './extension-detail-fields';
import type { ExploreShelfFilter } from './extension-filter-model';
import {
  MarketplaceShelf,
  MarketplaceShelfPlaceholder,
  type MarketplaceShelfLimitMode,
} from './marketplace-shelf';
import { PluginUninstallDialog } from './plugin-card';
import {
  groupMarketplaceShelves,
  MARKETPLACE_CATALOG_KEY,
  rankMarketplaceEntries,
  useMarketplaceCatalog,
} from './use-marketplace-catalog';

const SEARCH_SHOW_ALL_LIMIT = 48;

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
 * shelves with `+ See N more` expansion, unified plugin sub-page navigation, and empty recovery.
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
  onUninstallPlugin: (pluginId: string) => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation('settings');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const catalog = useMarketplaceCatalog();
  const [uninstalling, setUninstalling] = useState<{ id: string; name: string } | null>(null);
  const deferredQuery = useDeferredValue(query);

  const trimmedQuery = deferredQuery.trim();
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
  const limitMode: MarketplaceShelfLimitMode =
    searching && visibleEntries.length <= SEARCH_SHOW_ALL_LIMIT
      ? 'all'
      : shelf === 'all'
        ? 'featured'
        : 'batch';
  const shelfResetKey = `${shelf}:${trimmedQuery}`;

  function requestUninstall(id: string, name: string) {
    setUninstalling({ id, name });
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
        <MarketplaceShelfPlaceholder showTitle={shelf === 'all'} />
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
            limitMode={limitMode}
            resetKey={shelfResetKey}
            showTitle={shelf === 'all'}
            searching={searching}
            connected={connected}
            onOpenPlugin={onOpenPlugin}
            onUninstall={requestUninstall}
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
