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
import { ItemsPlaceholder, LoadingPlaceholder } from '../../../components/loading-placeholder';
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

/**
 * The view while its first answer is on the way, or its `loading` node: rows of placeholder
 * shapes (most views list), named by the plugin's label or "Loading…" for assistive technology.
 */
export function ViewLoading({ label }: { label?: string | undefined }) {
  const { t } = useTranslation('plugins');
  return (
    <LoadingPlaceholder label={label ?? t('hostView.loading')} className="min-h-0 flex-1 p-2">
      <ItemsPlaceholder count={4} size="sm" trailing="none" />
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
