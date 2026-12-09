import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { MarketplaceCard } from './marketplace-card';
import type { MarketplaceMatchedEntry } from './use-marketplace-catalog';

export { MarketplaceShelfPlaceholder } from './extension-placeholders';

const MIN_FEATURED_PER_SHELF = 6;
const MAX_FEATURED_PER_SHELF = 8;
const SINGLE_SHELF_INITIAL_LIMIT = 32;
const EXPAND_BATCH_SIZE = 32;
const SNAP_REMAINDER_LIMIT = 12;

export type MarketplaceShelfLimitMode = 'featured' | 'batch' | 'all';

/**
 * How many additional entries the next "See more" click reveals. Snaps to `remaining` when one
 * batch would leave only a small tail (`<= SNAP_REMAINDER_LIMIT`).
 */
function nextExpansionStep(remaining: number): number {
  if (remaining <= 0) return 0;
  if (remaining <= EXPAND_BATCH_SIZE + SNAP_REMAINDER_LIMIT) return remaining;
  return EXPAND_BATCH_SIZE;
}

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
 * container-responsive 1- or 2-column grid (`.extension-store-grid`) of `MarketplaceCard`s.
 * Limits initial mounted cards according to `limitMode`:
 * - `featured`: 6–8 featured entries (or 6 top matches while searching) with batched `+ See N more`
 *   expansion and a `Show fewer` collapse control.
 * - `batch`: 32 initial entries (snapped to all when `<= 44`) with batched `+ See N more` loading,
 *   for single-category views.
 * - `all`: renders every entry immediately (used for narrow search results).
 */
export function MarketplaceShelf({
  title,
  items,
  limitMode = 'featured',
  resetKey = '',
  showTitle = true,
  searching = false,
  connected,
  onOpenPlugin,
  onUninstall,
}: {
  title: string;
  items: readonly MarketplaceMatchedEntry[];
  limitMode?: MarketplaceShelfLimitMode;
  resetKey?: string;
  showTitle?: boolean;
  searching?: boolean;
  connected: boolean;
  onOpenPlugin: (pluginId: string) => void;
  onUninstall: (pluginId: string, name: string) => void;
}) {
  const { t } = useTranslation('settings');
  const [expansion, setExpansion] = useState<{ key: string; extra: number }>({
    key: resetKey,
    extra: 0,
  });

  const ordered = searching ? items : sortFeaturedFirst(items);
  const featuredCount = searching
    ? 0
    : ordered.reduce((count, { entry }) => count + (entry.featured ? 1 : 0), 0);

  let initialLimit: number;
  if (limitMode === 'all') {
    initialLimit = ordered.length;
  } else if (limitMode === 'batch') {
    initialLimit =
      ordered.length <= SINGLE_SHELF_INITIAL_LIMIT + SNAP_REMAINDER_LIMIT
        ? ordered.length
        : SINGLE_SHELF_INITIAL_LIMIT;
  } else {
    initialLimit = Math.min(
      ordered.length,
      searching
        ? MIN_FEATURED_PER_SHELF
        : Math.max(Math.min(featuredCount, MAX_FEATURED_PER_SHELF), MIN_FEATURED_PER_SHELF),
    );
  }

  const extra = expansion.key === resetKey ? expansion.extra : 0;
  const visibleCount = Math.min(ordered.length, initialLimit + extra);
  const visible = visibleCount < ordered.length ? ordered.slice(0, visibleCount) : ordered;
  const remaining = ordered.length - visibleCount;
  const nextStep = nextExpansionStep(remaining);
  const canCollapse = limitMode === 'featured' && visibleCount > initialLimit;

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
            onOpenPlugin={onOpenPlugin}
            onUninstall={onUninstall}
          />
        ))}
      </ul>
      {remaining > 0 || canCollapse ? (
        <div className="flex flex-wrap items-center justify-start gap-2 pt-0.5">
          {remaining > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground"
              onClick={() =>
                setExpansion((current) => ({
                  key: resetKey,
                  extra: (current.key === resetKey ? current.extra : 0) + nextStep,
                }))
              }
            >
              {nextStep < remaining
                ? t('extensions.marketplace.seeMoreBatch', { count: nextStep, remaining })
                : t('extensions.marketplace.seeMore', { count: remaining })}
            </Button>
          ) : null}
          {canCollapse ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setExpansion({ key: resetKey, extra: 0 })}
            >
              {t('extensions.marketplace.showFewer')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
