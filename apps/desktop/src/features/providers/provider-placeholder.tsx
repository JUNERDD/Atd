import { Item, ItemActions, ItemContent, ItemGroup } from '@atd/ui/components/item';
import { Skeleton } from '@atd/ui/components/skeleton';
import {
  LoadingPlaceholder,
  TextPlaceholder,
  type LineWidth,
} from '../../components/loading-placeholder';

const TITLE_WIDTHS: readonly LineWidth[] = ['twoFifths', 'third'];
const DESCRIPTION_WIDTHS: readonly LineWidth[] = ['threeQuarters', 'twoThirds'];

/**
 * Pure inner shapes for provider connection rows: reuses `.provider-connections`,
 * `.provider-connection-list`, `.provider-connection-row`, `.provider-identity` (22px brand tile),
 * and `.provider-model-controls` (`h-8` trigger + `size-7` More) so row geometry and the 616px
 * `@container provider-connections` stack match `ProviderConnections` 1:1. Wrap in
 * `LoadingPlaceholder`.
 */
export function ProviderConnectionsShapes({ count = 2 }: { count?: number }) {
  return (
    <ItemGroup className="provider-connections provider-connection-list">
      {Array.from({ length: count }, (_, index) => (
        <Item key={index} asChild variant="outline" className="provider-connection-row">
          <li>
            <div className="provider-identity">
              <Skeleton className="size-5.5 shrink-0 rounded-sm" />
              <ItemContent>
                <TextPlaceholder
                  slot="item-title"
                  width={TITLE_WIDTHS[index % TITLE_WIDTHS.length] ?? 'twoFifths'}
                />
                <TextPlaceholder
                  slot="item-description"
                  width={DESCRIPTION_WIDTHS[index % DESCRIPTION_WIDTHS.length] ?? 'threeQuarters'}
                />
              </ItemContent>
            </div>
            <ItemActions className="provider-model-controls">
              <Skeleton className="provider-model-trigger-placeholder h-8 w-44 shrink-0 rounded-2xl" />
              <Skeleton className="size-7 shrink-0 rounded-2xl" />
            </ItemActions>
          </li>
        </Item>
      ))}
    </ItemGroup>
  );
}

/** Provider connection rows while settings load, wrapped in `LoadingPlaceholder`. */
export function ProviderConnectionsPlaceholder({
  label,
  count = 2,
}: {
  label: string;
  count?: number;
}) {
  return (
    <LoadingPlaceholder label={label}>
      <ProviderConnectionsShapes count={count} />
    </LoadingPlaceholder>
  );
}

/**
 * Pure inner shapes for model alias rows: reuses `.provider-connections`,
 * `.provider-connection-row`, `.provider-identity` (22px brand tile), and `.model-alias-actions`
 * (`h-6` Edit button + `size-7` More) to match `ModelAliasRow` 1:1. Wrap in `LoadingPlaceholder`.
 */
export function ModelAliasesShapes({ count = 2 }: { count?: number }) {
  return (
    <ItemGroup className="provider-connections">
      {Array.from({ length: count }, (_, index) => (
        <Item key={index} asChild size="sm" variant="outline" className="provider-connection-row">
          <li>
            <div className="provider-identity">
              <Skeleton className="size-5.5 shrink-0 rounded-sm" />
              <ItemContent>
                <TextPlaceholder
                  slot="item-title"
                  width={TITLE_WIDTHS[index % TITLE_WIDTHS.length] ?? 'twoFifths'}
                />
                <TextPlaceholder
                  slot="item-description"
                  width={DESCRIPTION_WIDTHS[index % DESCRIPTION_WIDTHS.length] ?? 'threeQuarters'}
                />
              </ItemContent>
            </div>
            <ItemActions className="model-alias-actions">
              <Skeleton className="h-6 w-11 shrink-0 rounded-2xl" />
              <Skeleton className="size-7 shrink-0 rounded-2xl" />
            </ItemActions>
          </li>
        </Item>
      ))}
    </ItemGroup>
  );
}

/** Model alias rows while settings load, wrapped in `LoadingPlaceholder`. */
export function ModelAliasesPlaceholder({ label, count = 2 }: { label: string; count?: number }) {
  return (
    <LoadingPlaceholder label={label}>
      <ModelAliasesShapes count={count} />
    </LoadingPlaceholder>
  );
}

/**
 * Usage window blocks while `ProviderUsageDialog` fetches allowance data: preserves `label` for
 * assistive tech and renders 2 usage windows (label + right percentage, `h-2` progress bar, and
 * `xs` reset line) at `.panel-dialog-body`'s 16px (`gap-4`) stack rhythm.
 */
export function ProviderUsagePlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="gap-4">
      {[0, 1].map((index) => (
        <div key={index} className="grid gap-1.5">
          <div className="flex items-center justify-between gap-3">
            <TextPlaceholder width={index === 0 ? 'third' : 'twoFifths'} className="flex-1" />
            <Skeleton className="h-3 w-10 shrink-0 rounded-full" />
          </div>
          <Skeleton className="h-2 w-full rounded-2xl" />
          <TextPlaceholder size="xs" width={index === 0 ? 'half' : 'twoFifths'} />
        </div>
      ))}
    </LoadingPlaceholder>
  );
}
