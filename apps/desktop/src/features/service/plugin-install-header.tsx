import type { ReactNode } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry, PluginSummary } from '@atd/agent-contracts';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Skeleton } from '@atd/ui/components/skeleton';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import { useActionFooter } from '../../components/use-overlay-footer';
import { PluginPageIcon } from './plugin-metadata-disclosure';
import './plugin-page-flow.css';

/** Scheme A scrollable review sub-page with a floating glass overlay footer and fade mask. */
export function PluginFixedReviewShell({
  label,
  note,
  actions,
  children,
}: {
  label: string;
  note?: string | undefined;
  actions: ReactNode;
  children: ReactNode;
}) {
  const footerRef = useActionFooter<HTMLElement>();
  return (
    <section className="settings-editor extension-page plugin-subpage" aria-label={label}>
      <ScrollArea
        className="settings-page-scroll"
        viewportClassName="overlay-footer-fade"
        gutter="none"
        scrollShadow
      >
        <div className="plugin-page-flow">{children}</div>
      </ScrollArea>
      <footer ref={footerRef} className="editor-footer overlay-footer">
        {note ? <p className="settings-field-note">{note}</p> : null}
        <div>{actions}</div>
      </footer>
    </section>
  );
}

/**
 * Borderless Scheme A identity header for plugin update and install review pages: 32x32 brand or
 * source tile beside stacked title + mono version (or `vOld → vNew`) + clamped tagline.
 */
export function PreviewIdentityHeader({
  title,
  plugin,
  catalogEntry,
  source,
  name,
  versionLabel,
  versionLoading,
  tagline,
  taglineLoading,
}: {
  title: string;
  plugin: PluginSummary | null;
  catalogEntry: MarketplaceCatalogEntry | null;
  source?: PluginSummary['source'] | undefined;
  name: string;
  versionLabel: string | null;
  versionLoading?: boolean | undefined;
  tagline: string;
  taglineLoading?: boolean | undefined;
}) {
  return (
    <header className="plugin-identity-header">
      <div className="plugin-identity-main">
        <PluginPageIcon
          plugin={plugin}
          catalogEntry={catalogEntry}
          source={source}
          name={name || title}
        />
        <div className="plugin-identity-copy">
          <div
            className="plugin-identity-title-row"
            data-loading={!versionLabel && versionLoading ? 'true' : undefined}
          >
            <h1 className="plugin-identity-title" title={title}>
              {title}
            </h1>
            {versionLabel ? (
              <span className="plugin-identity-version font-mono tabular-nums">{versionLabel}</span>
            ) : versionLoading ? (
              <span className="loading-placeholder-delayed inline-flex" aria-hidden>
                <Skeleton className="h-4 w-16 shrink-0 rounded-full" />
              </span>
            ) : null}
          </div>
          {tagline ? (
            <p className="plugin-identity-tagline" data-clamped="true">
              {tagline}
            </p>
          ) : taglineLoading ? (
            <div className="loading-placeholder-delayed" aria-hidden>
              <TextPlaceholder size="sm" width="threeQuarters" />
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}

/** Delayed Scheme A skeleton mirroring the grouped card and metadata footer while fetching. */
export function UpdateLoadingPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="gap-5">
      <div className="plugin-flow-group">
        <div className="plugin-flow-row">
          <div className="min-w-0 flex-1">
            <TextPlaceholder width="third" />
            <TextPlaceholder size="xs" width="twoThirds" className="mt-1" />
          </div>
          <Skeleton className="h-4 w-14 shrink-0 rounded-full" />
        </div>
        <div className="plugin-flow-row">
          <div className="min-w-0 flex-1">
            <TextPlaceholder width="twoFifths" />
            <TextPlaceholder size="xs" width="half" className="mt-1" />
          </div>
        </div>
      </div>
      <footer className="plugin-meta-footer">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TextPlaceholder size="xs" width="quarter" />
          <Skeleton className="h-4 w-20 shrink-0 rounded-full" />
        </div>
      </footer>
    </LoadingPlaceholder>
  );
}

/** Calm single-row confirmation shown when an update check matches the installed revision. */
export function UpdateUpToDateCard({ name }: { name: string }) {
  const { t } = useTranslation('settings');
  return (
    <div className="plugin-flow-group">
      <div className="plugin-flow-row">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-status-green" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">
              {t('extensions.plugins.install.upToDateTitle')}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t('extensions.plugins.install.upToDateDescription', { name })}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
