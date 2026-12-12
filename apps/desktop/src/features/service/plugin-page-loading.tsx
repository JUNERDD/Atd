import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry, PluginSummary } from '@atd/agent-contracts';
import { Skeleton } from '@atd/ui/components/skeleton';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import { ExtensionLoadError } from './extension-detail-fields';
import { PluginPageIcon, PluginSubpageShell } from './plugin-metadata-disclosure';
import './plugin-page-flow.css';

/**
 * Loading and load-error fallback rendered inside `PluginSubpageShell` while detail resolves.
 * Keeps already-known identity chrome (icon, name, version, tagline) mounted synchronously outside
 * `LoadingPlaceholder` so navigating from Installed or Explore never flashes a blank header.
 */
export function PluginPageLoadingView({
  plugin,
  catalogEntry,
  name,
  version,
  description,
  error,
  onRetry,
}: {
  plugin: PluginSummary | null;
  catalogEntry: MarketplaceCatalogEntry | null;
  name: string;
  version?: string | undefined;
  description?: string | undefined;
  error: string | null;
  onRetry: () => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <PluginSubpageShell label={name}>
      <header className="plugin-identity-header">
        <div className="plugin-identity-main">
          <PluginPageIcon plugin={plugin} catalogEntry={catalogEntry} name={name} />
          <div className="plugin-identity-copy">
            <div
              className="plugin-identity-title-row"
              data-loading={!version && error === null ? 'true' : undefined}
            >
              <h1 className="plugin-identity-title" title={name}>
                {name}
              </h1>
              {version ? (
                <span className="plugin-identity-version font-mono">
                  {t('extensions.plugins.page.versionLabel', { version })}
                </span>
              ) : error === null ? (
                <span className="loading-placeholder-delayed inline-flex" aria-hidden>
                  <Skeleton className="h-4 w-10 shrink-0 rounded-full" />
                </span>
              ) : null}
            </div>
            {description ? (
              <p className="plugin-identity-tagline" data-clamped="true">
                {description}
              </p>
            ) : error === null ? (
              <div className="loading-placeholder-delayed" aria-hidden>
                <TextPlaceholder size="sm" width="threeQuarters" />
              </div>
            ) : null}
          </div>
        </div>
        {error === null ? (
          <div className="plugin-identity-trailing loading-placeholder-delayed" aria-hidden>
            <Skeleton className="h-4 w-16 shrink-0 rounded-full" />
            <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
            <Skeleton className="size-7 shrink-0 rounded-2xl" />
          </div>
        ) : null}
      </header>
      {error !== null ? (
        <ExtensionLoadError message={error} onRetry={onRetry} />
      ) : (
        <LoadingPlaceholder label={t('extensions.detailLoading')} className="gap-5">
          <div className="plugin-flow-group">
            <div className="plugin-flow-row">
              <div className="min-w-0 flex-1">
                <TextPlaceholder size="xs" width="quarter" />
                <TextPlaceholder width="twoFifths" className="mt-0.5" />
              </div>
              <Skeleton className="h-6 w-20 shrink-0 rounded-xl" />
            </div>
            <div className="plugin-flow-row">
              <div className="min-w-0 flex-1">
                <TextPlaceholder width="third" />
                <TextPlaceholder size="xs" width="twoThirds" className="mt-0.5" />
              </div>
              <Skeleton className="h-4 w-14 shrink-0 rounded-full" />
            </div>
            <div className="plugin-flow-row">
              <div className="min-w-0 flex-1">
                <TextPlaceholder width="twoFifths" />
                <TextPlaceholder size="xs" width="half" className="mt-0.5" />
              </div>
              <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
            </div>
          </div>
          <footer className="plugin-meta-footer">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TextPlaceholder size="xs" width="full" className="w-56" />
              <Skeleton className="h-4 w-24 shrink-0 rounded-full" />
            </div>
          </footer>
        </LoadingPlaceholder>
      )}
    </PluginSubpageShell>
  );
}
