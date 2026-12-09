import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { LabelPlaceholder } from './extension-detail-fields';
import { MarketplaceCard, MarketplaceCardPlaceholder } from './marketplace-card';
import type { MarketplaceMatchedEntry } from './use-marketplace-catalog';

const MIN_FEATURED_PER_SHELF = 6;
const MAX_FEATURED_PER_SHELF = 8;

function sortFeaturedFirst(items: readonly MarketplaceMatchedEntry[]): MarketplaceMatchedEntry[] {
  const featured: MarketplaceMatchedEntry[] = [];
  const rest: MarketplaceMatchedEntry[] = [];
  for (const item of items) {
    if (item.entry.featured) featured.push(item);
    else rest.push(item);
  }
  return [...featured, ...rest];
}

/**
 * One category shelf (`App / Marketplace shelf · Rhea`, Figma `5160:2`): category heading above a
 * container-responsive 1- or 2-column grid (`.extension-store-grid`) of `MarketplaceCard`s. Shows
 * 6–8 featured entries by default with an in-place `+ See N more` expansion toggle unless
 * `showAll` is set (single-category view, hide-installed filter, or active search).
 */
export function MarketplaceShelf({
  title,
  items,
  showAll = false,
  showTitle = true,
  searching = false,
  connected,
  installingIds,
  onInstantAdd,
  onOpenPlugin,
  onReviewInstall,
  onUninstall,
}: {
  title: string;
  items: readonly MarketplaceMatchedEntry[];
  showAll?: boolean;
  showTitle?: boolean;
  searching?: boolean;
  connected: boolean;
  installingIds: ReadonlySet<string>;
  onInstantAdd: (entry: MarketplaceCatalogEntry) => void;
  onOpenPlugin: (pluginId: string) => void;
  onReviewInstall: (pluginId: string) => void;
  onUninstall: (pluginId: string, name: string) => void;
}) {
  const { t } = useTranslation('settings');
  const [expanded, setExpanded] = useState(false);

  const ordered = searching ? items : sortFeaturedFirst(items);
  const featuredCount = ordered.reduce((count, { entry }) => count + (entry.featured ? 1 : 0), 0);
  const collapsedLimit = Math.min(
    ordered.length,
    Math.max(Math.min(featuredCount, MAX_FEATURED_PER_SHELF), MIN_FEATURED_PER_SHELF),
  );
  const isExpanded = showAll || expanded;
  const visible = isExpanded ? ordered : ordered.slice(0, collapsedLimit);
  const remaining = ordered.length - collapsedLimit;

  return (
    <section className="settings-extension-group" aria-label={title}>
      {showTitle ? <h3 className="settings-section-title">{title}</h3> : null}
      <ul className="extension-store-grid">
        {visible.map(({ entry, match }) => (
          <MarketplaceCard
            key={entry.id}
            entry={entry}
            match={match}
            connected={connected}
            installing={installingIds.has(entry.id)}
            onInstantAdd={onInstantAdd}
            onOpenPlugin={onOpenPlugin}
            onReviewInstall={onReviewInstall}
            onUninstall={onUninstall}
          />
        ))}
      </ul>
      {!showAll && remaining > 0 ? (
        <div className="flex justify-start pt-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-foreground"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded
              ? t('extensions.marketplace.showFewer')
              : t('extensions.marketplace.seeMore', { count: remaining })}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** Loading placeholder mirroring two `MarketplaceShelf` groups. */
export function MarketplaceShelfPlaceholder() {
  return (
    <div className="flex flex-col gap-6">
      <div className="settings-extension-group">
        <LabelPlaceholder width="short" />
        <ul className="extension-store-grid">
          <MarketplaceCardPlaceholder />
          <MarketplaceCardPlaceholder wideTitle />
          <MarketplaceCardPlaceholder wideTitle />
          <MarketplaceCardPlaceholder />
        </ul>
      </div>
      <div className="settings-extension-group">
        <LabelPlaceholder width="long" />
        <ul className="extension-store-grid">
          <MarketplaceCardPlaceholder wideTitle />
          <MarketplaceCardPlaceholder />
        </ul>
      </div>
    </div>
  );
}
