import { RotateCw, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Skeleton } from '@atd/ui/components/skeleton';
import { cn } from '@atd/ui/lib/utils';
import { LoadingPlaceholder } from '../../../components/loading-placeholder';

/**
 * The surface's place while its description or document loads (`App / Plugin surface frame ·
 * Rhea`, State=Loading): three centered placeholder lines, named for assistive technology.
 */
export function SurfaceLoading({ className }: { className?: string | undefined }) {
  const { t } = useTranslation('plugins');
  return (
    <LoadingPlaceholder
      label={t('surface.loading')}
      className={cn('items-center justify-center gap-2.5 p-4', className)}
    >
      <Skeleton className="h-3 w-24" />
      <Skeleton className="h-10 w-40" />
      <Skeleton className="h-3 w-36" />
    </LoadingPlaceholder>
  );
}

/**
 * Why the surface cannot be shown, with Retry (`App / Plugin view error · Rhea`): a muted alert,
 * the title, the reason, then an outline Retry. `reason` is the service's text for a failed read.
 */
export function SurfaceError({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  const { t } = useTranslation('plugins');
  return (
    <div
      role="alert"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 py-6 text-center"
    >
      <TriangleAlert className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-sm font-medium wrap-anywhere">{t('surface.failure.title')}</p>
        <p className="text-xs wrap-anywhere text-muted-foreground">{reason}</p>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        <RotateCw />
        {t('surface.retry')}
      </Button>
    </div>
  );
}
