import type { ComponentProps, ReactNode } from 'react';
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@atd/ui/components/card';
import { ItemActions } from '@atd/ui/components/item';
import { Skeleton } from '@atd/ui/components/skeleton';
import { cn } from '@atd/ui/lib/utils';
import { ItemContextMenu } from './item-menu';
import { TextPlaceholder } from './loading-placeholder';
import './list-card.css';
import './open-row.css';

/**
 * The cards of an overview, as many columns of at least 240px as its width holds; a list whose
 * cards need more room sets `--list-card-min` through `className`.
 */
export function ListCardGrid({
  className,
  children,
}: {
  className?: string | undefined;
  children: ReactNode;
}) {
  return <ul className={cn('list-card-grid', className)}>{children}</ul>;
}

/** Pointer handlers a list adds to the button that opens a whole card, such as a drag out. */
export type ListCardOpenGesture = Pick<
  ComponentProps<'button'>,
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onClickCapture'
>;

/**
 * One item of an overview as a card (`ListCardGrid`): Settings › Extensions lists plugins with it
 * and both app lists list apps (Figma `App / Plugin card · Rhea`, `App / App list card · Rhea`).
 * The header holds the 36px media and the name, with an optional line under it, and the actions
 * centered on the media; then the description, clamped to two lines with room for two, so cards
 * keep one height; and at the foot the meta line, which truncates before the badges after it (on a
 * card too narrow for the badges alone, they wrap onto a second line). With
 * `open` the whole card opens a page: its button fills the card beneath the content and paints
 * hover and focus (open-row.css), and takes the list's `gesture` handlers. A card whose actions
 * hold a More menu passes its items as `menu` too, so a right-click on the card opens them.
 */
export function ListCard({
  media,
  name,
  nameText,
  detail,
  actions,
  menu,
  description,
  descriptionText,
  meta,
  badges,
  open,
  busy,
}: {
  media: ReactNode;
  /** The name as shown, which may mark a search match. */
  name: ReactNode;
  /** The name as plain text, for the tooltip of a truncated name. */
  nameText: string;
  /** A line under the name, such as an installed plugin's source and version. */
  detail?: string | undefined;
  /** Controls at the end of the header. */
  actions?: ReactNode;
  /** The items of the More menu in `actions` (`item-menu.tsx`), which a right-click opens too. */
  menu?: ReactNode;
  /** The description as shown, or what stands in for a missing one. */
  description: ReactNode;
  /** The description as plain text, for its tooltip. */
  descriptionText?: string | undefined;
  /** What the item holds or when it last changed. */
  meta: string;
  /** States after the meta line. */
  badges?: ReactNode;
  /** The page the whole card opens: its button's accessible name and handler. */
  open?:
    | { label: string; onOpen: () => void; gesture?: ListCardOpenGesture | undefined }
    | undefined;
  /** A write for this item is running. */
  busy?: boolean | undefined;
}) {
  return (
    <li className="list-card-cell" aria-busy={busy || undefined}>
      <ItemContextMenu menu={menu}>
        <Card size="sm" className={open ? 'list-card open-row' : 'list-card'}>
          {open && (
            <button
              {...open.gesture}
              type="button"
              className="open-row-button"
              aria-label={open.label}
              onClick={open.onOpen}
            />
          )}
          <CardHeader>
            <div className="flex min-w-0 items-center gap-3">
              {media}
              <div className="min-w-0">
                <CardTitle className="truncate text-sm" title={nameText}>
                  {name}
                </CardTitle>
                {detail ? (
                  <p className="truncate text-xs text-muted-foreground" title={detail}>
                    {detail}
                  </p>
                ) : null}
              </div>
            </div>
            {actions ? <CardAction>{actions}</CardAction> : null}
          </CardHeader>
          <CardContent>
            <p className="list-card-description text-muted-foreground" title={descriptionText}>
              {description}
            </p>
          </CardContent>
          <CardFooter className="list-card-footer">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={meta}>
              {meta}
            </span>
            {badges}
          </CardFooter>
        </Card>
      </ItemContextMenu>
    </li>
  );
}

export type ListCardPlaceholderActions = 'none' | 'switch-more' | 'icons-3' | 'icon';

function renderListCardActions(actions: ListCardPlaceholderActions) {
  switch (actions) {
    case 'none':
      return null;
    case 'switch-more':
      return (
        <CardAction>
          <ItemActions>
            <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
            <Skeleton className="size-7 shrink-0 rounded-2xl" />
          </ItemActions>
        </CardAction>
      );
    case 'icons-3':
      return (
        <CardAction>
          <ItemActions className="gap-1">
            <Skeleton className="size-7 shrink-0 rounded-2xl" />
            <Skeleton className="size-7 shrink-0 rounded-2xl" />
            <Skeleton className="size-7 shrink-0 rounded-2xl" />
          </ItemActions>
        </CardAction>
      );
    case 'icon':
      return (
        <CardAction>
          <ItemActions className="gap-1">
            <Skeleton className="size-7 shrink-0 rounded-2xl" />
          </ItemActions>
        </CardAction>
      );
  }
}

/**
 * Cards standing in for an overview's cards while it loads (inside `LoadingPlaceholder`): the
 * same grid, card size and slots as `ListCard`, with the 36px media, the name (plus optional
 * `detail` subtitle line and `actions` footprint in `CardAction`), the two-line description and
 * the meta line as placeholders. `media` follows the cards' own media: an app's rounded tile, or
 * the ring plugins and memories set their icons in. `className` takes the grid class of the list
 * it replaces, such as its own `--list-card-min`.
 */
export function ListCardGridPlaceholder({
  count = 4,
  media = 'tile',
  detail = false,
  actions = 'none',
  className,
}: {
  count?: number;
  media?: 'tile' | 'ring';
  detail?: boolean;
  actions?: ListCardPlaceholderActions;
  className?: string | undefined;
}) {
  return (
    <ul className={cn('list-card-grid', className)}>
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="list-card-cell">
          <Card size="sm" className="list-card">
            <CardHeader>
              <div className="flex min-w-0 items-center gap-3">
                <Skeleton
                  className={cn(
                    'size-9 shrink-0',
                    media === 'ring' ? 'rounded-full' : 'rounded-xl',
                  )}
                />
                <div className="min-w-0 flex-1">
                  <TextPlaceholder width={index % 2 ? 'third' : 'twoFifths'} />
                  {detail && <TextPlaceholder size="xs" width="quarter" />}
                </div>
              </div>
              {renderListCardActions(actions)}
            </CardHeader>
            <CardContent>
              <TextPlaceholder width="full" />
              <TextPlaceholder width={index % 2 ? 'half' : 'twoThirds'} />
            </CardContent>
            <CardFooter className="list-card-footer">
              <div className="min-w-0 flex-1">
                <TextPlaceholder size="xs" width="third" />
              </div>
            </CardFooter>
          </Card>
        </li>
      ))}
    </ul>
  );
}
