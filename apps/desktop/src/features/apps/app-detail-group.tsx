import { useId, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia } from '@atd/ui/components/item';
import { Skeleton } from '@atd/ui/components/skeleton';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';

/**
 * One section of app details, with an optional notice or footer. The children are
 * list items for the loaded rows, a loading placeholder or an error with a retry action.
 */
export function AppDetailSection({
  title,
  notice,
  footer,
  children,
}: {
  title: string;
  notice?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section className="app-detail-section" aria-labelledby={id}>
      <div className="app-detail-section-header">
        <h3 id={id} className="settings-section-title">
          {title}
        </h3>
      </div>
      <div className="app-detail-section-content">
        {notice}
        {children && <ItemGroup>{children}</ItemGroup>}
        {footer}
      </div>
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
    <Item asChild size="sm" className="app-detail-row">
      <li>{content}</li>
    </Item>
  ) : (
    <Item size="sm" className="app-detail-row">
      {content}
    </Item>
  );
}

/**
 * A group's rows while they load: placeholders with the group's anatomy (optional
 * leading icon, title over description with `item-description` alignment, optional metadata line,
 * and trailing control footprint) at the rows' size, so the group keeps its place and its rows
 * take the placeholders' places. One list item holds them under a single loading announcement.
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
 * A section's shapes while the whole app detail page loads.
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
      <ItemGroup className="app-detail-section-content">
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
    </section>
  );
}

/**
 * An inline read error with a retry action.
 */
export function AppDetailStatusRow({ error, onRetry }: { error: string; onRetry: () => void }) {
  const { t } = useTranslation('apps');
  return (
    <Item asChild size="sm" className="app-detail-row">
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
