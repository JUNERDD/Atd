import { useId, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia } from '@atd/ui/components/item';
import { Skeleton } from '@atd/ui/components/skeleton';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';

/**
 * One group of an app's page (Versions, Widgets, Permissions, Data), laid out like the grouped
 * boxes of the General settings: the title (with an optional trailing control, such as Versions'
 * Show all), an optional notice, the rows in one `settings-card` whose hairlines divide them, and
 * a footnote under the card that explains the group. `children` are `Item` rows (`li`), an
 * `AppDetailRowsPlaceholder` while they load, or an `AppDetailStatusRow` when they could not.
 */
export function AppDetailSection({
  title,
  action,
  notice,
  footer,
  children,
}: {
  title: string;
  action?: ReactNode;
  notice?: ReactNode;
  footer?: string | undefined;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="app-detail-section" aria-labelledby={id}>
      <div className="app-detail-section-header">
        <h3 id={id} className="settings-section-title">
          {title}
        </h3>
        {action}
      </div>
      {notice}
      <Card size="sm" className="settings-card">
        <ItemGroup>{children}</ItemGroup>
      </Card>
      {footer && <p className="app-detail-footnote">{footer}</p>}
    </section>
  );
}

/** Trailing control shape a placeholder row reserves to match its loaded row's `ItemActions`. */
export type AppDetailRowTrailing = 'none' | 'switch' | 'ask-switch' | 'button';

function renderPlaceholderTrailing(trailing: AppDetailRowTrailing) {
  switch (trailing) {
    case 'switch':
      return (
        <ItemActions className="ml-auto shrink-0">
          <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
        </ItemActions>
      );
    case 'ask-switch':
      return (
        <ItemActions className="ml-auto shrink-0">
          <Skeleton className="size-7 shrink-0 rounded-2xl" />
          <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
        </ItemActions>
      );
    case 'button':
      return (
        <ItemActions className="ml-auto shrink-0">
          <Skeleton className="h-7 w-20 shrink-0 rounded-2xl" />
        </ItemActions>
      );
    case 'none':
      return null;
  }
}

function AppDetailPlaceholderRow({
  index,
  media,
  meta,
  trailing,
  asListItem = false,
}: {
  index: number;
  media: boolean;
  meta: boolean;
  trailing: AppDetailRowTrailing;
  asListItem?: boolean;
}) {
  const content = (
    <>
      {media && (
        <ItemMedia variant="icon">
          <Skeleton className="size-4 rounded-md" />
        </ItemMedia>
      )}
      <ItemContent className="min-w-[min(120px,100%)]">
        <TextPlaceholder slot="item-title" width={index % 2 ? 'third' : 'quarter'} />
        <TextPlaceholder slot="item-description" width={index % 2 ? 'half' : 'twoThirds'} />
        {meta && <TextPlaceholder size="xs" width={index % 2 ? 'twoFifths' : 'third'} />}
      </ItemContent>
      {renderPlaceholderTrailing(trailing)}
    </>
  );
  return asListItem ? (
    <Item asChild size="sm" className="settings-card-row">
      <li>{content}</li>
    </Item>
  ) : (
    <Item size="sm" className="settings-card-row">
      {content}
    </Item>
  );
}

/**
 * A group's rows while they load: placeholder rows in the card, with the group's anatomy (optional
 * leading icon, title over description with `item-description` alignment, optional metadata line,
 * and trailing control footprint) at the rows' size, so the group keeps its place and its rows
 * take the placeholders' places. One `li` of the card's list holds them all, so the list gains no
 * nested list; the card's hairlines still divide them.
 */
export function AppDetailRowsPlaceholder({
  label,
  count = 3,
  media = false,
  meta = false,
  trailing = 'none',
}: {
  /** What is loading, for assistive technology ("Loading versions…"). */
  label: string;
  count?: number;
  media?: boolean;
  /** Whether each row includes a third, muted metadata line (`.app-detail-meta`). */
  meta?: boolean;
  trailing?: AppDetailRowTrailing;
}) {
  return (
    <li>
      <LoadingPlaceholder label={label}>
        {Array.from({ length: count }, (_, index) => (
          <AppDetailPlaceholderRow
            key={index}
            index={index}
            media={media}
            meta={meta}
            trailing={trailing}
          />
        ))}
      </LoadingPlaceholder>
    </li>
  );
}

/**
 * One section card of an app's page while the whole page loads (`AppDetailPagePlaceholder`):
 * matches `AppDetailSection`'s 24px title header, `settings-card` row group and 16px footnote.
 */
export function AppDetailSectionPlaceholder({
  count = 3,
  media = false,
  meta = false,
  trailing = 'none',
}: {
  count?: number;
  media?: boolean;
  meta?: boolean;
  trailing?: AppDetailRowTrailing;
}) {
  return (
    <section className="app-detail-section">
      <div className="app-detail-section-header">
        <TextPlaceholder width="quarter" className="min-w-0 flex-1" />
      </div>
      <Card size="sm" className="settings-card">
        <ItemGroup>
          {Array.from({ length: count }, (_, index) => (
            <AppDetailPlaceholderRow
              key={index}
              index={index}
              media={media}
              meta={meta}
              trailing={trailing}
              asListItem
            />
          ))}
        </ItemGroup>
      </Card>
      <TextPlaceholder size="xs" width="threeQuarters" />
    </section>
  );
}

/**
 * Why a group's rows could not be read, with Try again: one row in the card, so the group keeps
 * its place and shape until a retry brings its rows.
 */
export function AppDetailStatusRow({ error, onRetry }: { error: string; onRetry: () => void }) {
  const { t } = useTranslation('apps');
  return (
    <Item asChild size="sm" className="settings-card-row">
      <li>
        <ItemContent>
          <p className="settings-inline-error" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>{error}</span>
          </p>
        </ItemContent>
        <ItemActions className="ml-auto">
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {t('panel.retry')}
          </Button>
        </ItemActions>
      </li>
    </Item>
  );
}
