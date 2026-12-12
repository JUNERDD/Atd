import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, Package } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginDetail, PluginInstallPreview, PluginSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@atd/ui/components/empty';
import { useSettingsSubpage } from '../settings/settings-navigation';
import { ExtensionLoadError } from './extension-detail-fields';
import { buildCatalogMap, resolveCatalogEntryForPlugin } from './extension-filter-model';
import { ExtensionPage } from './extension-page';
import {
  PluginFixedReviewShell,
  PreviewIdentityHeader,
  UpdateLoadingPlaceholder,
  UpdateUpToDateCard,
} from './plugin-install-header';
import { resolveVersionBadge } from './plugin-install-model';
import { PluginInstallPreviewView, PluginPreviewMetadataFooter } from './plugin-install-preview';
import { PluginInstallSourceForm } from './plugin-install-source-form';
import './plugin-page-flow.css';
import { fetchableSource, pluginSourceText, type PluginSourceSpec } from './plugin-rows';
import { parsePluginSource } from './plugin-source';
import { pickMarketplaceText, useMarketplaceCatalog } from './use-marketplace-catalog';
import { usePluginLabels } from './use-plugin-labels';
import type { PluginResult } from './use-plugin-mutations';

/**
 * Reviews and installs or updates a plugin bundle. Dedicated updates (`updateOf`), pushed previews
 * (`previewOf`), and deep-linked catalog installs (`installOf`) render directly in Scheme A's calm
 * borderless identity-header flow without a disabled source form; manual installation keeps the
 * source entry bar above the same redesigned preview.
 */
export function PluginInstallPage({
  updateOf,
  updateName,
  targetPlugin,
  previewOf,
  installOf,
  connected,
  busy,
  onBack,
  onPreview,
  onPreviewUpdate,
  onReadPreview,
  onInstall,
}: {
  /** The installed plugin to update, or undefined to install a new one. */
  updateOf?: string | undefined;
  updateName?: string | undefined;
  /** Current installed summary when updating, for icon, localized copy, and version delta. */
  targetPlugin?: PluginSummary | undefined;
  /** A preview the service already made, to review and install as it is. */
  previewOf?: string | undefined;
  /** A catalog plugin slug from an `atd://plugins/<slug>` link to fetch and review at once. */
  installOf?: string | undefined;
  connected: boolean;
  busy: boolean;
  onBack: () => void;
  onPreview: (source: PluginSourceSpec) => Promise<PluginResult<PluginInstallPreview>>;
  onPreviewUpdate: (id: string) => Promise<PluginResult<PluginInstallPreview>>;
  onReadPreview: (previewId: string) => Promise<PluginResult<PluginInstallPreview>>;
  onInstall: (previewId: string, isUpdate: boolean) => Promise<PluginResult<PluginDetail>>;
}) {
  const { t, i18n } = useTranslation('settings');
  const labels = usePluginLabels();
  const catalog = useMarketplaceCatalog();
  const catalogById = useMemo(() => buildCatalogMap(catalog.plugins), [catalog.plugins]);
  const language = i18n.resolvedLanguage ?? i18n.language;

  const [text, setText] = useState(() =>
    installOf !== undefined ? pluginSourceText({ kind: 'catalog', id: installOf }) : '',
  );
  const [preview, setPreview] = useState<PluginInstallPreview | null>(null);
  const [error, setError] = useState('');
  const updating = updateOf !== undefined;
  const fixedSource = updating || previewOf !== undefined || installOf !== undefined;
  const [fetching, setFetching] = useState(fixedSource);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const loadedAttempt = useRef(-1);
  const source = parsePluginSource(text);

  useEffect(() => {
    if (!connected || !fixedSource || loadedAttempt.current === loadAttempt) return;
    const load =
      updateOf !== undefined
        ? onPreviewUpdate(updateOf)
        : previewOf !== undefined
          ? onReadPreview(previewOf)
          : installOf !== undefined
            ? onPreview({ kind: 'catalog', id: installOf })
            : null;
    if (!load) return;
    let active = true;
    void load.then((result) => {
      if (!active) return;
      loadedAttempt.current = loadAttempt;
      setFetching(false);
      if (result.ok) {
        setPreview(result.value);
        const fetchable = fetchableSource(result.value.source);
        if (fetchable) setText(pluginSourceText(fetchable));
      } else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [
    connected,
    fixedSource,
    installOf,
    loadAttempt,
    onPreview,
    onPreviewUpdate,
    onReadPreview,
    previewOf,
    updateOf,
  ]);

  const catalogEntry = useMemo(() => {
    if (targetPlugin) return resolveCatalogEntryForPlugin(targetPlugin, catalogById) ?? null;
    const catalogId =
      installOf ??
      (preview?.source.kind === 'catalog' ? preview.source.id : undefined) ??
      preview?.plugin.manifest.name;
    return catalogId ? (catalogById.get(catalogId) ?? null) : null;
  }, [catalogById, installOf, preview, targetPlugin]);

  const displayName =
    (catalogEntry ? pickMarketplaceText(catalogEntry.title, language) : '') ||
    (targetPlugin ? labels.name(targetPlugin) : '') ||
    updateName ||
    preview?.plugin.manifest.displayName ||
    preview?.plugin.manifest.name ||
    updateOf ||
    installOf ||
    '';

  const tagline =
    (catalogEntry ? pickMarketplaceText(catalogEntry.tagline, language) : '') ||
    preview?.plugin.manifest.description ||
    (targetPlugin ? labels.description(targetPlugin) : '') ||
    '';

  const currentRevision = preview?.existing?.revision ?? targetPlugin?.revision;
  const isSameRevision = Boolean(
    updating && preview && currentRevision && preview.revision === currentRevision,
  );
  const isUpdateCommit = updating || Boolean(preview?.existing);
  const versionLabel = resolveVersionBadge({
    updating,
    isSameRevision,
    currentVersion: targetPlugin?.version,
    nextVersion: preview?.plugin.manifest.version ?? preview?.resolved.version,
    versionLabel: (version) => t('extensions.plugins.page.versionLabel', { version }),
    versionChange: (from, to) => t('extensions.plugins.install.versionChange', { from, to }),
    newRevisionLabel: t('extensions.plugins.install.newRevision'),
  });

  const breadcrumbTitle = updating
    ? t('extensions.plugins.install.updateTitle', { name: displayName || updateOf })
    : t('extensions.plugins.install.title');

  useSettingsSubpage(
    fixedSource ? { title: breadcrumbTitle, backLabel: t('extensions.plugins.page.back') } : null,
  );

  function retryFixedLoad() {
    if (!connected || fetching) return;
    setError('');
    setPreview(null);
    setFetching(true);
    setLoadAttempt((attempt) => attempt + 1);
  }

  function fetchPreview() {
    if (!text.trim() || !source) {
      setError(
        text.trim()
          ? t('extensions.plugins.install.sourceInvalid')
          : t('extensions.plugins.install.sourceRequired'),
      );
      document.getElementById('plugin-install-source')?.focus();
      return;
    }
    setError('');
    setFetching(true);
    void onPreview(source).then((result) => {
      setFetching(false);
      if (result.ok) setPreview(result.value);
      else setError(result.error);
    });
  }

  function install() {
    if (!preview || busy || isSameRevision) return;
    setError('');
    void onInstall(preview.previewId, isUpdateCommit).then((result) => {
      if (!result.ok) setError(result.error);
    });
  }

  const footerNote = isSameRevision
    ? undefined
    : isUpdateCommit
      ? preview?.permissions.needsReview
        ? t('extensions.plugins.install.keepsStateNeedsReview')
        : t('extensions.plugins.install.keepsState')
      : t('extensions.plugins.install.startsOff');

  const commitLabel = busy
    ? isUpdateCommit
      ? t('extensions.plugins.install.updatingAction')
      : t('extensions.plugins.install.installingAction')
    : isUpdateCommit
      ? t('extensions.plugins.install.updateAction')
      : t('extensions.plugins.install.installAction');

  const footerActions = isSameRevision ? (
    <Button type="button" onClick={onBack}>
      {t('extensions.plugins.install.doneAction')}
    </Button>
  ) : (
    <>
      <Button type="button" variant="glass" onClick={onBack}>
        {t('extensions.cancel')}
      </Button>
      <Button
        type="button"
        disabled={!connected || !preview}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        className="aria-disabled:opacity-50"
        onClick={install}
      >
        {commitLabel}
      </Button>
    </>
  );

  if (fixedSource) {
    const headingTitle = isUpdateCommit
      ? t('extensions.plugins.install.updateTitle', { name: displayName || updateOf })
      : displayName
        ? t('extensions.plugins.install.installTitle', { name: displayName })
        : t('extensions.plugins.install.title');

    return (
      <PluginFixedReviewShell label={breadcrumbTitle} note={footerNote} actions={footerActions}>
        <PreviewIdentityHeader
          title={headingTitle}
          plugin={targetPlugin ?? null}
          catalogEntry={catalogEntry}
          source={preview?.source ?? targetPlugin?.source}
          name={displayName}
          versionLabel={versionLabel}
          versionLoading={fetching && !preview}
          tagline={tagline}
          taglineLoading={fetching && !preview}
        />
        {error && !preview ? (
          <ExtensionLoadError message={error} onRetry={connected ? retryFixedLoad : undefined} />
        ) : null}
        {error && preview ? (
          <p role="alert" className="settings-inline-error">
            <CircleAlert aria-hidden />
            <span>{error}</span>
          </p>
        ) : null}
        {fetching && !preview ? (
          <UpdateLoadingPlaceholder label={t('extensions.plugins.install.fetching')} />
        ) : preview ? (
          isSameRevision ? (
            <>
              <UpdateUpToDateCard name={displayName} />
              <PluginPreviewMetadataFooter preview={preview} />
            </>
          ) : (
            <PluginInstallPreviewView
              preview={preview}
              displayName={displayName}
              updating={updating}
            />
          )
        ) : null}
      </PluginFixedReviewShell>
    );
  }

  return (
    <ExtensionPage
      label={breadcrumbTitle}
      title={breadcrumbTitle}
      description={t('extensions.plugins.install.description')}
      backLabel={t('extensions.plugins.page.back')}
      {...(footerNote !== undefined ? { note: footerNote } : {})}
      actions={footerActions}
    >
      <PluginInstallSourceForm
        text={text}
        source={source}
        connected={connected}
        busy={busy}
        fetching={fetching}
        hasPreview={Boolean(preview)}
        error={error}
        onChange={(value) => {
          setText(value);
          setPreview(null);
          setError('');
        }}
        onSubmit={fetchPreview}
      />
      {preview ? (
        <div className="plugin-page-flow">
          <PreviewIdentityHeader
            title={displayName}
            plugin={null}
            catalogEntry={catalogEntry}
            source={preview.source}
            name={displayName}
            versionLabel={versionLabel}
            tagline={tagline}
          />
          <PluginInstallPreviewView preview={preview} displayName={displayName} />
        </div>
      ) : fetching ? (
        <UpdateLoadingPlaceholder label={t('extensions.plugins.install.fetching')} />
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Package />
            </EmptyMedia>
            <EmptyTitle>{t('extensions.plugins.install.emptyTitle')}</EmptyTitle>
            <EmptyDescription>{t('extensions.plugins.install.emptyDescription')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </ExtensionPage>
  );
}
