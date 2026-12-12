import { useId, useState, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry, PluginInstallPreview } from '@atd/agent-contracts';
import { PreinstallTabsPlaceholder } from './plugin-connect-placeholder';
import { PluginDetailPresentation } from './plugin-detail-presentation';
import { PluginPreinstallTabs } from './plugin-preinstall-tabs';
import { pickMarketplaceText } from './use-marketplace-catalog';
import './plugin-page-flow.css';

const METHOD_KEYS = {
  instant: 'connect.preinstall.methodInstant',
  oauth: 'connect.preinstall.methodOauth',
  form: 'connect.preinstall.methodForm',
  local: 'connect.preinstall.methodLocal',
} as const satisfies Record<MarketplaceCatalogEntry['setupKind'], string>;

/**
 * Pre-install capability preview backed by loaded `PluginInstallPreview` components: renders
 * Scheme A underline tabs (`PluginPreinstallTabs`) whenever any component is declared — including
 * single-kind / single-MCP plugins — with a delayed tab+card placeholder while loading and a quiet
 * borderless fallback only when no preview components exist or preview loading is unavailable.
 */
export function PluginPreinstallSummary({
  catalogEntry,
  preview,
  language,
  loading = false,
}: {
  catalogEntry: MarketplaceCatalogEntry | null;
  preview: PluginInstallPreview | null;
  language: string;
  loading?: boolean;
}): ReactNode {
  const { t } = useTranslation('plugins');
  const components = preview?.plugin.components ?? [];
  const presentation = preview?.plugin.atd?.detail;
  if (preview !== null && (components.length > 0 || presentation)) {
    return (
      <PluginPreinstallTabs
        pluginId={catalogEntry?.id ?? preview.plugin.manifest.name}
        components={components}
        locales={preview.plugin.atd?.locales}
        language={language}
        overview={
          presentation ? (
            <PluginDetailPresentation presentation={presentation} language={language} />
          ) : null
        }
      />
    );
  }
  if (loading && !preview) return <PreinstallTabsPlaceholder />;

  const summary = catalogEntry ? pickMarketplaceText(catalogEntry.summary, language).trim() : '';
  const tagline = catalogEntry ? pickMarketplaceText(catalogEntry.tagline, language).trim() : '';
  const distinctSummary = summary && summary !== tagline ? summary : '';
  const text = distinctSummary || tagline || preview?.plugin.manifest.description?.trim() || '';
  const methodLabel = catalogEntry ? t(METHOD_KEYS[catalogEntry.setupKind]) : null;
  if (!text && !methodLabel) return null;

  return (
    <div className="plugin-preinstall-summary">
      <div className="plugin-preinstall-head">
        <span className="font-medium">{t('connect.preinstall.includedTitle')}</span>
        {methodLabel ? <span className="plugin-text-subtle">{methodLabel}</span> : null}
      </div>
      {text ? <p className="plugin-preinstall-copy">{text}</p> : null}
    </div>
  );
}

/** Quiet single-line borderless security note with inline expandable details. */
export function QuietSecurityNote({ name }: { name: string }): ReactNode {
  const { t } = useTranslation('plugins');
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <div className="plugin-security-note">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{t('connect.security.summary')}</span>
        <button
          type="button"
          className="cursor-pointer rounded-sm text-xs text-muted-foreground underline underline-offset-2 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? t('connect.security.less') : t('connect.security.more')}
        </button>
      </div>
      {open ? (
        <ul
          id={detailsId}
          className="m-0 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground"
        >
          <li>{t('connect.security.actions')}</li>
          <li>{t('connect.security.credentials')}</li>
          <li>{t('connect.security.control', { name })}</li>
        </ul>
      ) : null}
    </div>
  );
}
