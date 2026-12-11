import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Skeleton } from '@atd/ui/components/skeleton';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import { AppDetailSectionPlaceholder } from './app-detail-group';
import './apps.css';

/**
 * The identity header and Permissions section while an app loads.
 */
export function AppDetailBodyShapes() {
  return (
    <>
      <div className="app-detail-hero">
        <Skeleton className="app-detail-hero-icon size-16 shrink-0 rounded-xl" />
        <div className="app-detail-hero-name">
          <TextPlaceholder size="hero" width="twoFifths" className="w-full" />
        </div>
        <div className="app-detail-hero-body">
          <TextPlaceholder width="fourFifths" />
          <TextPlaceholder width="half" />
        </div>
        <div className="app-detail-hero-actions">
          <Skeleton className="h-8 w-20 shrink-0 rounded-2xl" />
          <Skeleton className="h-4 w-24 shrink-0 rounded-md" />
          <div className="flex h-8 items-center gap-2">
            <Skeleton className="h-4 w-24 shrink-0 rounded-md" />
            <Skeleton className="size-4 shrink-0 rounded-md" />
          </div>
        </div>
      </div>
      <AppDetailSectionPlaceholder count={2} trailing="ask-switch" />
    </>
  );
}

/**
 * An app's detail page while the apps list is still loading (`ExtensionAppPage`): matches
 * `AppDetailPage`'s `.app-detail` scroll frame and `.app-detail-body` rhythm.
 */
export function AppDetailPagePlaceholder({ label }: { label: string }) {
  const { t } = useTranslation('apps');
  return (
    <section className="app-detail" aria-label={t('detail.label')}>
      <ScrollArea className="settings-page-scroll" gutter="none" scrollShadow>
        <LoadingPlaceholder label={label} className="app-detail-body">
          <AppDetailBodyShapes />
        </LoadingPlaceholder>
      </ScrollArea>
    </section>
  );
}
