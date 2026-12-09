import { useTranslation } from 'react-i18next';
import { Card, CardContent } from '@atd/ui/components/card';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Skeleton } from '@atd/ui/components/skeleton';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import { AppDetailSectionPlaceholder } from './app-detail-group';
import './apps.css';

/**
 * Pure inner shapes of an app's detail page: the 64px hero banner (responsive at `@container
 * settings (width >= 480px)`) and the Versions and Permissions section cards beneath it. Wrap in
 * `LoadingPlaceholder`.
 */
export function AppDetailBodyShapes() {
  return (
    <>
      <Card size="sm" className="app-detail-hero">
        <CardContent className="app-detail-hero-layout">
          <Skeleton className="app-detail-hero-icon size-16 shrink-0 rounded-xl" />
          <div className="app-detail-hero-name">
            <TextPlaceholder size="hero" width="twoFifths" className="w-full" />
          </div>
          <div className="app-detail-hero-body">
            <div className="mb-1 flex min-w-0 flex-col">
              <TextPlaceholder width="fourFifths" />
              <TextPlaceholder width="half" />
            </div>
            <TextPlaceholder size="xs" width="third" />
          </div>
          <div className="app-detail-hero-actions">
            <Skeleton className="h-8 w-20 shrink-0 rounded-2xl" />
            <Skeleton className="h-8 w-36 shrink-0 rounded-2xl" />
            <Skeleton className="size-8 shrink-0 rounded-2xl" />
          </div>
        </CardContent>
      </Card>
      <AppDetailSectionPlaceholder count={3} meta trailing="button" />
      <AppDetailSectionPlaceholder count={2} media trailing="ask-switch" />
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
