import type { ReactNode } from 'react';
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia } from '@atd/ui/components/item';
import { Skeleton } from '@atd/ui/components/skeleton';
import { cn } from '@atd/ui/lib/utils';
import './loading-placeholder.css';

/**
 * The region a page, list or detail view shows before its first content arrives: `Skeleton`
 * shapes laid out like that content, so the view keeps its structure instead of going blank or
 * swapping a line of text for a different layout. Assistive technology hears `label`, which names
 * what is loading ("Loading commands…"); the shapes are hidden from it. The region fades in after a
 * short delay, so a load that finishes at once shows nothing.
 *
 * Shapes follow the anatomy of the content they stand in for: rows (`ItemsPlaceholder`), cards
 * (`ListCardGridPlaceholder` in `list-card.tsx`), form fields (`FieldsPlaceholder`), or a feature's
 * own composition of `Skeleton` and `TextPlaceholder` inside the same containers its content uses.
 */
export function LoadingPlaceholder({
  label,
  className,
  children,
}: {
  label: string;
  className?: string | undefined;
  /** The shapes; a region with none (a window's first frame) only names the task. */
  children?: ReactNode;
}) {
  return (
    <output className={cn('loading-placeholder', className)} aria-busy="true">
      <span className="sr-only">{label}</span>
      <div className="loading-placeholder-shapes" aria-hidden>
        {children}
      </div>
    </output>
  );
}

/** Line lengths as fractions of the line's container (`data-width` in the CSS). */
const LINE_WIDTHS = [
  'quarter',
  'third',
  'twoFifths',
  'half',
  'threeFifths',
  'twoThirds',
  'threeQuarters',
  'fourFifths',
  'full',
] as const;

export type LineWidth = (typeof LINE_WIDTHS)[number];

/** Lengths that vary from row to row, so a column of placeholders reads as text, not stripes. */
const TITLE_WIDTHS: readonly LineWidth[] = ['twoFifths', 'third', 'half', 'quarter'];
const DESCRIPTION_WIDTHS: readonly LineWidth[] = [
  'threeQuarters',
  'twoThirds',
  'fourFifths',
  'threeFifths',
];
const META_WIDTHS: readonly LineWidth[] = ['third', 'twoFifths', 'quarter', 'half'];

export type TextPlaceholderSize = 'xs' | 'sm' | 'title' | 'hero' | 'heading';
export type TextPlaceholderSlot = 'item-title' | 'item-description';
export type ItemsPlaceholderSize = 'default' | 'sm' | 'xs';
export type ItemsPlaceholderMedia = 'icon' | 'tile' | 'brand' | 'none';
export type ItemsPlaceholderTrailing = 'switch' | 'switch-more' | 'button' | 'badge-icon' | 'none';

/** The length of row `index`'s line in a column whose lines vary as `widths` does. */
function lineWidth(widths: readonly LineWidth[], index: number): LineWidth {
  return widths[index % widths.length] ?? 'half';
}

/**
 * One line of text: a rounded bar centered in the line box of the text it stands in for, so a
 * swap to real text keeps the height. `xs` matches 12/16, `sm` 14/20, `title` 18/24 (plugin
 * identity title), `hero` 20/28 (app detail hero name), and `heading` a page title's 24/32.
 * Setting `slot` stamps `data-slot` on the line box so `ItemMedia`'s description alignment matches
 * loaded `Item` rows.
 */
export function TextPlaceholder({
  size = 'sm',
  width = 'half',
  slot,
  className,
}: {
  size?: TextPlaceholderSize;
  width?: LineWidth;
  slot?: TextPlaceholderSlot | undefined;
  className?: string | undefined;
}) {
  return (
    <span
      data-slot={slot}
      className={cn(
        'flex items-center',
        size === 'xs' && 'h-4',
        size === 'sm' && 'h-5',
        size === 'title' && 'h-6',
        size === 'hero' && 'h-7',
        size === 'heading' && 'h-8',
        className,
      )}
    >
      <Skeleton
        data-width={width}
        className={cn(
          'line-placeholder rounded-full',
          size === 'xs' && 'h-2.5',
          size === 'sm' && 'h-3',
          size === 'title' && 'h-4',
          size === 'hero' && 'h-4.5',
          size === 'heading' && 'h-5',
        )}
      />
    </span>
  );
}

function renderItemMedia(media: ItemsPlaceholderMedia) {
  switch (media) {
    case 'icon':
      return (
        <ItemMedia variant="icon">
          <Skeleton className="size-4 rounded-md" />
        </ItemMedia>
      );
    case 'tile':
      // Rendered directly without `ItemMedia` so extension-page `[data-slot="item-media"]` rules
      // do not draw a second bordered box around the 32px tile skeleton.
      return <Skeleton className="size-8 shrink-0 rounded-lg" />;
    case 'brand':
      return <Skeleton className="size-5.5 shrink-0 rounded-sm" />;
    case 'none':
      return null;
  }
}

function renderItemTrailing(trailing: ItemsPlaceholderTrailing, trailingSlot: ReactNode) {
  if (trailingSlot !== undefined) {
    return trailingSlot ? <ItemActions className="shrink-0">{trailingSlot}</ItemActions> : null;
  }
  switch (trailing) {
    case 'switch':
      return (
        <ItemActions className="shrink-0">
          <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
        </ItemActions>
      );
    case 'switch-more':
      return (
        <ItemActions className="shrink-0">
          <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
          <Skeleton className="size-7 shrink-0 rounded-2xl" />
        </ItemActions>
      );
    case 'button':
      return (
        <ItemActions className="shrink-0">
          <Skeleton className="h-7 w-16 shrink-0 rounded-2xl" />
        </ItemActions>
      );
    case 'badge-icon':
      return (
        <ItemActions className="shrink-0">
          <Skeleton className="h-5 w-14 shrink-0 rounded-full" />
          <Skeleton className="size-7 shrink-0 rounded-2xl" />
        </ItemActions>
      );
    case 'none':
      return null;
  }
}

/**
 * Rows of an `ItemGroup` list (settings cards, commands, automations, extensions, providers, runs):
 * each row renders an `Item asChild` `<li>` at the real rows' size, variant, media, text stack and
 * `ItemActions` footprint. The description line sets `data-slot="item-description"` so `ItemMedia`
 * aligns to the first line exactly as in loaded rows; `inCard` applies `settings-card-row`.
 */
export function ItemsPlaceholder({
  count = 3,
  size = 'default',
  variant = 'default',
  media = 'icon',
  titleSize = 'sm',
  description = true,
  descriptionSize = 'sm',
  meta = false,
  trailing = 'switch',
  trailingSlot,
  inCard = false,
  listClassName,
  rowClassName,
}: {
  count?: number;
  size?: ItemsPlaceholderSize;
  variant?: 'default' | 'outline';
  media?: ItemsPlaceholderMedia;
  titleSize?: 'sm' | 'xs';
  description?: boolean;
  descriptionSize?: 'sm' | 'xs';
  meta?: boolean;
  trailing?: ItemsPlaceholderTrailing;
  /** Custom trailing controls rendered inside `ItemActions` instead of the `trailing` preset. */
  trailingSlot?: ReactNode;
  inCard?: boolean;
  listClassName?: string | undefined;
  rowClassName?: string | undefined;
}) {
  return (
    <ItemGroup className={listClassName}>
      {Array.from({ length: count }, (_, index) => (
        <Item
          key={index}
          asChild
          size={size}
          variant={variant}
          className={cn(inCard && 'settings-card-row', rowClassName)}
        >
          <li>
            {renderItemMedia(media)}
            <ItemContent>
              <TextPlaceholder
                size={titleSize}
                slot="item-title"
                width={lineWidth(TITLE_WIDTHS, index)}
              />
              {description && (
                <TextPlaceholder
                  size={descriptionSize}
                  slot="item-description"
                  width={lineWidth(DESCRIPTION_WIDTHS, index)}
                />
              )}
              {meta && <TextPlaceholder size="xs" width={lineWidth(META_WIDTHS, index)} />}
            </ItemContent>
            {renderItemTrailing(trailing, trailingSlot)}
          </li>
        </Item>
      ))}
    </ItemGroup>
  );
}

/**
 * Labeled fields of an editor or detail form: a label line over a control at the shared 32px
 * control height, with the 8px label-to-control (`.settings-field`) and 16px field-to-field
 * (`.editor-fields` / `.settings-fields`) rhythm of the editor forms.
 */
export function FieldsPlaceholder({
  count = 3,
  className,
}: {
  count?: number;
  className?: string | undefined;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-4', className)}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex min-w-0 flex-col gap-2">
          <TextPlaceholder width={lineWidth(TITLE_WIDTHS, index)} />
          <Skeleton className="h-8 w-full" />
        </div>
      ))}
    </div>
  );
}
