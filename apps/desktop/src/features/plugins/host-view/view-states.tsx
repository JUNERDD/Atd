import type { ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { HostViewNode } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@atd/ui/components/empty';
import { Skeleton } from '@atd/ui/components/skeleton';
import {
  LoadingPlaceholder,
  TextPlaceholder,
  type LineWidth,
} from '../../../components/loading-placeholder';
import type { PluginViewFailure } from './view-session';

/** A centered state of the view's body: an icon, a title, a line of detail, and actions. */
export function ViewMessage({
  icon,
  title,
  description,
  children,
}: {
  icon?: ReactNode;
  title: string;
  description?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <Empty className="p-6">
      <EmptyHeader>
        {icon ? <EmptyMedia variant="icon">{icon}</EmptyMedia> : null}
        <EmptyTitle className="wrap-anywhere">{title}</EmptyTitle>
        {description ? (
          <EmptyDescription className="wrap-anywhere">{description}</EmptyDescription>
        ) : null}
      </EmptyHeader>
      {children ? (
        <EmptyContent className="flex-row flex-wrap justify-center">{children}</EmptyContent>
      ) : null}
    </Empty>
  );
}

/** Title and subtitle line lengths for placeholder rows in a host view collection. */
const VIEW_ROW_WIDTHS: readonly (readonly [LineWidth, LineWidth])[] = [
  ['twoFifths', 'threeQuarters'],
  ['third', 'twoThirds'],
  ['half', 'fourFifths'],
  ['twoFifths', 'threeFifths'],
];

/**
 * The view while its first answer is on the way, or its `loading` node: matches `ViewCollection`'s
 * `Command` geometry (optional 40px `CommandInput` search bar, `CommandGroup` heading, and compact
 * `CommandItem` rows with 0 gap), named by the plugin's label or "Loading…" for assistive
 * technology.
 */
export function ViewLoading({
  label,
  search = true,
}: {
  label?: string | undefined;
  /** Whether to reserve the 40px `CommandInput` search bar (`false` inside `/` quick-panel drills). */
  search?: boolean;
}) {
  const { t } = useTranslation('plugins');
  return (
    <LoadingPlaceholder
      label={label ?? t('hostView.loading')}
      className="min-h-0 flex-1 overflow-hidden px-2 py-1"
    >
      {search && (
        <div className="p-1">
          <Skeleton className="h-8 w-full rounded-2xl" />
        </div>
      )}
      <div className="min-h-0 flex-1 pb-2">
        <div className="p-1">
          <div className="px-2 py-1.5">
            <TextPlaceholder size="xs" width="quarter" />
          </div>
          {VIEW_ROW_WIDTHS.map(([titleWidth, subtitleWidth], index) => (
            <div key={index} className="flex min-h-7 items-center gap-2 px-2 py-1.5">
              <Skeleton className="size-4 shrink-0 rounded-md" />
              <div className="flex min-w-0 flex-1 flex-col">
                <TextPlaceholder width={titleWidth} />
                <TextPlaceholder size="xs" width={subtitleWidth} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * Why the view cannot be shown (an answer the service refused, a patch past the node limit, or a
 * failed call), with Retry. The service's message for a failed call is shown as it came.
 */
export function ViewFailureMessage({
  failure,
  onRetry,
}: {
  failure: PluginViewFailure;
  onRetry: () => void;
}) {
  const { t } = useTranslation('plugins');
  const description =
    failure.reason === 'error' ? failure.message : t(`hostView.failure.${failure.reason}`);
  return (
    <ViewMessage
      icon={<CircleAlert />}
      title={t('hostView.failure.title')}
      description={description}
    >
      <Button type="button" variant="outline" onClick={onRetry}>
        {t('hostView.retry')}
      </Button>
    </ViewMessage>
  );
}

/** The plugin's own `error` node, with Retry (`refresh`) when it offers one. */
export function ViewErrorNode({
  node,
  onRetry,
}: {
  node: Extract<HostViewNode, { type: 'error' }>;
  onRetry: () => void;
}) {
  const { t } = useTranslation('plugins');
  return (
    <ViewMessage
      icon={<CircleAlert />}
      title={node.title ?? t('hostView.failure.title')}
      description={node.reason}
    >
      {node.retry ? (
        <Button type="button" variant="outline" onClick={onRetry}>
          {t('hostView.retry')}
        </Button>
      ) : null}
    </ViewMessage>
  );
}
