import { Skeleton } from '@atd/ui/components/skeleton';
import { cn } from '@atd/ui/lib/utils';
import { TextPlaceholder } from '../../components/loading-placeholder';
import './extension-overview.css';

const OPS_TITLE_WIDTHS = ['twoFifths', 'third', 'half', 'quarter'] as const;
const OPS_DESC_WIDTHS = ['threeQuarters', 'twoThirds', 'fourFifths', 'threeFifths'] as const;

/**
 * A short label line at a fixed length, for a label column sized by its longest label or a
 * group's title: percentage lengths would collapse a column that sizes to its content.
 */
export function LabelPlaceholder({ width = 'short' }: { width?: 'short' | 'long' }) {
  return (
    <span className="flex h-5 items-center">
      <Skeleton className={cn('h-3 rounded-full', width === 'short' ? 'w-14' : 'w-20')} />
    </span>
  );
}

/**
 * `ExtensionDetailFields` while its facts load (inside `LoadingPlaceholder`): the same panel and
 * label/value grid, with label and value lines of varying length.
 */
export function ExtensionDetailFieldsPlaceholder({ count = 4 }: { count?: number }) {
  return (
    <div className="extension-detail-fields">
      {Array.from({ length: count }, (_, index) => (
        <div key={index}>
          <LabelPlaceholder width={index % 2 ? 'short' : 'long'} />
          <TextPlaceholder width={index % 2 ? 'twoFifths' : 'threeFifths'} />
        </div>
      ))}
    </div>
  );
}

/** Loading skeleton matching `MarketplaceCard`'s single-row storefront geometry. */
export function MarketplaceCardPlaceholder({ wideTitle = false }: { wideTitle?: boolean }) {
  return (
    <li className="list-card-cell">
      <div className="extension-store-card flex-1">
        <Skeleton className="size-8 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1">
          <TextPlaceholder width={wideTitle ? 'twoFifths' : 'third'} />
          <TextPlaceholder
            size="xs"
            width={wideTitle ? 'threeFifths' : 'twoThirds'}
            className="mt-0.5"
          />
        </div>
        <Skeleton className="size-7 shrink-0 rounded-2xl" />
      </div>
    </li>
  );
}

/**
 * Loading placeholder mirroring `MarketplaceShelf` groups: two titled featured shelves for the
 * `All` view, or one titleless 6-card grid when filtered to a single category shelf.
 */
export function MarketplaceShelfPlaceholder({ showTitle = true }: { showTitle?: boolean }) {
  if (!showTitle) {
    return (
      <div className="settings-extension-group">
        <ul className="extension-store-grid">
          <MarketplaceCardPlaceholder />
          <MarketplaceCardPlaceholder wideTitle />
          <MarketplaceCardPlaceholder wideTitle />
          <MarketplaceCardPlaceholder />
          <MarketplaceCardPlaceholder />
          <MarketplaceCardPlaceholder wideTitle />
        </ul>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="settings-extension-group">
        <LabelPlaceholder width="short" />
        <ul className="extension-store-grid">
          <MarketplaceCardPlaceholder />
          <MarketplaceCardPlaceholder wideTitle />
          <MarketplaceCardPlaceholder wideTitle />
          <MarketplaceCardPlaceholder />
          <MarketplaceCardPlaceholder />
          <MarketplaceCardPlaceholder wideTitle />
        </ul>
      </div>
      <div className="settings-extension-group">
        <LabelPlaceholder width="long" />
        <ul className="extension-store-grid">
          <MarketplaceCardPlaceholder wideTitle />
          <MarketplaceCardPlaceholder />
          <MarketplaceCardPlaceholder />
          <MarketplaceCardPlaceholder wideTitle />
        </ul>
      </div>
    </div>
  );
}

/** Loading skeleton matching `.extension-ops-group` and calm operations rows. */
export function ExtensionOpsPlaceholder({
  count = 4,
  trailing = 'switch-more',
}: {
  count?: number;
  /** Matches plugin/app rows (switch + More button) or host rows (disclosure chevron). */
  trailing?: 'switch-more' | 'chevron';
}) {
  return (
    <ul className="extension-ops-group">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="extension-ops-row">
          <Skeleton className="size-8 shrink-0 rounded-lg" />
          <div className="min-w-0 flex-1">
            <TextPlaceholder width={OPS_TITLE_WIDTHS[index % OPS_TITLE_WIDTHS.length] ?? 'half'} />
            <TextPlaceholder
              size="xs"
              width={OPS_DESC_WIDTHS[index % OPS_DESC_WIDTHS.length] ?? 'twoThirds'}
              className="mt-0.5"
            />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {trailing === 'chevron' ? (
              <Skeleton className="size-4 shrink-0 rounded-md" />
            ) : (
              <>
                <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
                <Skeleton className="size-7 shrink-0 rounded-2xl" />
              </>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Pure inner shapes of the Installed plugin list: ops section titles (`px-1` `text-xs` 16px)
 * over grouped plugin rows and built-in/workspace host rows. Wrap in `LoadingPlaceholder`.
 */
export function PluginListPlaceholderShapes() {
  return (
    <>
      <div className="settings-extension-group">
        <span className="flex h-4 items-center px-1">
          <Skeleton className="h-2.5 w-16 rounded-full" />
        </span>
        <ExtensionOpsPlaceholder count={3} trailing="switch-more" />
      </div>
      <div className="settings-extension-group">
        <span className="flex h-4 items-center px-1">
          <Skeleton className="h-2.5 w-20 rounded-full" />
        </span>
        <ExtensionOpsPlaceholder count={2} trailing="chevron" />
      </div>
    </>
  );
}
