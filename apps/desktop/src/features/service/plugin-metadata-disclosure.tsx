import { useState, type ReactNode } from 'react';
import { Blocks, ChevronDown, FolderCode, GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  MarketplaceCatalogEntry,
  PluginDetail,
  PluginInstallPreview,
  PluginSummary,
} from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@atd/ui/components/collapsible';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Skeleton } from '@atd/ui/components/skeleton';
import { cn } from '@atd/ui/lib/utils';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import type { ExtensionMcpTransport } from './extension-detail-rows';
import { ExtensionLoadError, type DetailField } from './extension-detail-fields';
import './extension-overview.css';
import { MarketplaceBrand } from './marketplace-brand';
import { PluginIcon } from './plugin-card';
import './plugin-page-flow.css';
import { usePluginMetadataSummary } from './use-plugin-metadata';

function PluginSourceGlyph({ source }: { source: PluginSummary['source'] }) {
  if (source?.kind === 'local') return <FolderCode />;
  if (source?.kind === 'git') return <GitBranch />;
  return <Blocks />;
}

/**
 * Leading 32x32 icon tile for `ExtensionPluginPage`: uses the official `MarketplaceBrand` tile
 * whenever a catalog entry matches (both before and after install), and falls back to the calm
 * entity glyph tile for non-catalog and host plugins.
 */
export function PluginPageIcon({
  plugin,
  catalogEntry,
  name,
}: {
  plugin: PluginSummary | null;
  catalogEntry: MarketplaceCatalogEntry | null;
  name: string;
}) {
  if (catalogEntry) {
    return (
      <MarketplaceBrand
        icon={catalogEntry.icon}
        category={catalogEntry.category}
        name={name}
        size="md"
      />
    );
  }
  return (
    <span
      className="extension-entity-tile"
      data-tone={plugin?.origin === 'host' ? 'muted' : undefined}
      aria-hidden
    >
      {plugin?.origin === 'host' ? (
        <PluginIcon plugin={plugin} />
      ) : (
        <PluginSourceGlyph source={plugin?.source} />
      )}
    </span>
  );
}

function PluginNoticeBar({
  tone,
  message,
  actionLabel,
  disabled,
  busy,
  onAction,
}: {
  tone?: 'blue';
  message: ReactNode;
  actionLabel: string;
  disabled: boolean;
  busy?: boolean | undefined;
  onAction: () => void;
}) {
  return (
    <div className="plugin-notice-bar" data-tone={tone}>
      {message}
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-auto px-0 font-medium text-link"
        disabled={disabled || Boolean(busy)}
        aria-busy={busy || undefined}
        onClick={onAction}
      >
        {actionLabel}
      </Button>
    </div>
  );
}

/** Quiet single-line update banner rendered only when a newer catalog version is available. */
export function PluginUpdateNotice({
  version,
  disabled,
  busy,
  onUpdate,
}: {
  version: string | null;
  disabled: boolean;
  busy?: boolean | undefined;
  onUpdate: () => void;
}) {
  const { t } = useTranslation('settings');
  if (!version) return null;
  return (
    <PluginNoticeBar
      tone="blue"
      message={
        <span className="flex min-w-0 items-center gap-2">
          <span className="extension-status-dot" data-tone="blue" aria-hidden />
          <span>{t('extensions.plugins.page.updateNotice', { version })}</span>
        </span>
      }
      actionLabel={
        busy ? t('extensions.plugins.page.updating') : t('extensions.plugins.page.updateNow')
      }
      disabled={disabled}
      busy={busy}
      onAction={onUpdate}
    />
  );
}

/** Quiet single-line notice when an installed plugin is turned off and can be re-enabled. */
export function PluginDisabledNotice({
  name,
  disabled,
  onEnable,
}: {
  name: string;
  disabled: boolean;
  onEnable: () => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <PluginNoticeBar
      message={<span>{t('extensions.plugins.page.disabledNotice', { name })}</span>}
      actionLabel={t('extensions.plugins.page.enable')}
      disabled={disabled}
      onAction={onEnable}
    />
  );
}

/**
 * Quiet borderless metadata footer at the bottom of `ExtensionPluginPage`: shows a single-line
 * summary (`source · license · Installed <date>`) with an inline collapsible disclosure for
 * technical package fields.
 */
export function PluginMetadataDisclosure({
  summaryParts,
  fields,
}: {
  summaryParts: readonly string[];
  fields: readonly DetailField[];
}) {
  const { t } = useTranslation('settings');
  const [open, setOpen] = useState(false);
  if (!summaryParts.length && !fields.length) return null;
  return (
    <footer className="plugin-meta-footer">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0">{summaryParts.join(' · ')}</span>
          {fields.length > 0 ? (
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="group/details inline-flex shrink-0 items-center gap-1 rounded-md text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              >
                <span>
                  {open
                    ? t('extensions.plugins.page.hideTechnicalDetails')
                    : t('extensions.plugins.page.technicalDetails')}
                </span>
                <ChevronDown
                  className="size-3.5 shrink-0 transition-transform group-data-[state=open]/details:rotate-180"
                  aria-hidden="true"
                />
              </button>
            </CollapsibleTrigger>
          ) : null}
        </div>
        {fields.length > 0 ? (
          <CollapsibleContent className="pt-2">
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
              {fields.map((field) => (
                <div key={field.label} className="inline-flex min-w-0 items-baseline gap-1.5">
                  <dt className="plugin-text-subtle shrink-0">{field.label}</dt>
                  <dd className={cn('min-w-0 break-all', field.mono && 'font-mono')}>
                    {field.value}
                  </dd>
                </div>
              ))}
            </dl>
          </CollapsibleContent>
        ) : null}
      </Collapsible>
    </footer>
  );
}

/** Resolves metadata summary + fields for the current connect preview and renders the footer. */
export function PluginMetadataFooter({
  plugin,
  detail,
  catalogEntry,
  preview,
  mcpTransport = null,
}: {
  plugin: PluginSummary | null;
  detail: PluginDetail | null;
  catalogEntry: MarketplaceCatalogEntry | null;
  preview: PluginInstallPreview | null;
  mcpTransport?: ExtensionMcpTransport | null | undefined;
}) {
  const meta = usePluginMetadataSummary(plugin, detail, catalogEntry, preview, mcpTransport);
  return <PluginMetadataDisclosure summaryParts={meta.summaryParts} fields={meta.fields} />;
}

/** Shared scrollable `.plugin-subpage` frame for `ExtensionPluginPage` and its loading view. */
export function PluginSubpageShell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="settings-editor extension-page plugin-subpage" aria-label={label}>
      <ScrollArea className="settings-page-scroll" gutter="none" scrollShadow>
        <div className="plugin-page-flow">{children}</div>
      </ScrollArea>
    </section>
  );
}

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
