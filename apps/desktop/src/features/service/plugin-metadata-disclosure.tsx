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
import { cn } from '@atd/ui/lib/utils';
import type { ExtensionMcpTransport } from './extension-detail-rows';
import type { DetailField } from './extension-detail-fields';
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
 * Leading 40x40 icon tile for plugin secondary-page headers: uses the official `MarketplaceBrand`
 * tile whenever a catalog entry matches (both before and after install), and falls back to the
 * calm entity glyph tile for non-catalog and host plugins.
 */
export function PluginPageIcon({
  plugin,
  catalogEntry,
  source,
  name,
}: {
  plugin: PluginSummary | null;
  catalogEntry: MarketplaceCatalogEntry | null;
  source?: PluginSummary['source'] | undefined;
  name: string;
}) {
  if (catalogEntry) {
    return (
      <MarketplaceBrand
        icon={catalogEntry.icon}
        category={catalogEntry.category}
        name={name}
        size="lg"
      />
    );
  }
  return (
    <span
      className="extension-entity-tile"
      data-size="lg"
      data-tone={plugin?.origin === 'host' ? 'muted' : undefined}
      aria-hidden
    >
      {plugin?.origin === 'host' ? (
        <PluginIcon plugin={plugin} />
      ) : (
        <PluginSourceGlyph source={plugin?.source ?? source} />
      )}
    </span>
  );
}

/** Quiet single-line Scheme A notice strip with a trailing action button. */
export function PluginNoticeBar({
  tone,
  message,
  actionLabel,
  disabled,
  busy,
  onAction,
}: {
  tone?: 'blue' | 'amber';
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
  note,
}: {
  summaryParts: readonly string[];
  fields: readonly DetailField[];
  note?: string | undefined;
}) {
  const { t } = useTranslation('settings');
  const [open, setOpen] = useState(false);
  const hasDetails = fields.length > 0 || Boolean(note);
  if (!summaryParts.length && !hasDetails) return null;
  return (
    <footer className="plugin-meta-footer">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0">{summaryParts.join(' · ')}</span>
          {hasDetails ? (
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
        {hasDetails ? (
          <CollapsibleContent className="pt-2">
            {fields.length > 0 ? (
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
            ) : null}
            {note ? <p className="plugin-text-subtle mt-2 text-xs text-pretty">{note}</p> : null}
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
