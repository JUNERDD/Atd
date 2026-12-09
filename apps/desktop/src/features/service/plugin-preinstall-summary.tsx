import { useId, useState, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry, PluginInstallPreview } from '@atd/agent-contracts';
import { PreinstallListPlaceholder } from './plugin-connect-placeholder';
import { PluginPreinstallTabs } from './plugin-preinstall-tabs';
import { pickMarketplaceText } from './use-marketplace-catalog';
import { COMPONENT_KINDS, usePluginLabels } from './use-plugin-labels';
import './plugin-page-flow.css';

const METHOD_KEYS = {
  instant: 'connect.preinstall.methodInstant',
  oauth: 'connect.preinstall.methodOauth',
  form: 'connect.preinstall.methodForm',
  local: 'connect.preinstall.methodLocal',
} as const satisfies Record<MarketplaceCatalogEntry['setupKind'], string>;

/** Borderless pre-install summary backed only by real catalog copy and loaded preview components. */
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
  const labels = usePluginLabels();
  const components = preview?.plugin.components ?? [];
  const componentGroups = COMPONENT_KINDS.flatMap((kind) => {
    const names = components.filter((item) => item.kind === kind).map((item) => item.name);
    return names.length ? [{ kind, label: labels.count(kind, names.length), names }] : [];
  });
  const summary = catalogEntry ? pickMarketplaceText(catalogEntry.summary, language).trim() : '';
  const tagline = catalogEntry ? pickMarketplaceText(catalogEntry.tagline, language).trim() : '';
  const distinctSummary = summary && summary !== tagline ? summary : '';
  const text = distinctSummary || tagline || preview?.plugin.manifest.description?.trim() || '';
  const methodLabel = catalogEntry ? t(METHOD_KEYS[catalogEntry.setupKind]) : null;
  const mcpCount = components.filter((item) => item.kind === 'mcp').length;
  const useTabPreview =
    preview !== null && components.length > 0 && (components.length > mcpCount || mcpCount > 1);
  const showPlaceholder = loading && !preview;
  if (!text && componentGroups.length === 0 && !methodLabel && !showPlaceholder) return null;

  if (useTabPreview) {
    return (
      <PluginPreinstallTabs
        pluginId={catalogEntry?.id ?? preview.plugin.manifest.name}
        components={components}
        locales={preview.plugin.atd?.locales}
        language={language}
      />
    );
  }

  return (
    <div className="plugin-preinstall-summary">
      <div className="plugin-preinstall-head">
        <span className="font-medium">{t('connect.preinstall.includedTitle')}</span>
        {methodLabel ? <span className="plugin-text-subtle">{methodLabel}</span> : null}
      </div>
      {text ? <p className="plugin-preinstall-copy">{text}</p> : null}
      {componentGroups.length ? (
        <dl className="plugin-preinstall-list">
          {componentGroups.map((group) => (
            <div key={group.kind} className="plugin-preinstall-row">
              <dt className="plugin-preinstall-kind">{group.label}</dt>
              <dd className="plugin-preinstall-items">
                {group.names.map((itemName) => (
                  <span key={itemName} className="plugin-preinstall-item">
                    {itemName}
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      ) : showPlaceholder ? (
        <PreinstallListPlaceholder />
      ) : null}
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
