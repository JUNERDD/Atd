import { useEffect, useRef, useState } from 'react';
import { CircleAlert, Download, Package } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginDetail, PluginInstallPreview } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@atd/ui/components/empty';
import { Input } from '@atd/ui/components/input';
import { Label } from '@atd/ui/components/label';
import { ExtensionDetailStatus } from './extension-detail-fields';
import { ExtensionPage } from './extension-page';
import { PluginInstallPreviewView } from './plugin-install-preview';
import { fetchableSource, pluginSourceText, type PluginSourceSpec } from './plugin-rows';
import { parsePluginSource } from './plugin-source';
import type { PluginResult } from './use-plugin-mutations';

/**
 * Installs a plugin in two steps. Fetch copies the bundle from the plugin marketplace, a local
 * folder, a Git repository or an npm package into staging and shows what it holds; nothing runs.
 * Install publishes that preview, and the root then opens the plugin's page, where it waits turned
 * off. Editing the source drops the preview, so what is installed is always what was reviewed. With
 * `updateOf` the page fetches that plugin's recorded source at once and Install updates it. With
 * `previewOf` it loads a preview made outside the app (`atd plugin push`) at once and Install
 * installs that one. With `installOf` (`atd://plugins/<slug>`) it pre-fills and fetches that
 * catalog plugin's preview at once. Errors stay on the page.
 */
export function PluginInstallPage({
  updateOf,
  updateName,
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
  onInstall: (previewId: string) => Promise<PluginResult<PluginDetail>>;
}) {
  const { t } = useTranslation('settings');
  const [text, setText] = useState(() =>
    installOf !== undefined ? pluginSourceText({ kind: 'catalog', id: installOf }) : '',
  );
  const [preview, setPreview] = useState<PluginInstallPreview | null>(null);
  const [error, setError] = useState('');
  // An update, made preview, or deep-linked catalog plugin loads as the page opens; the root keys
  // the page by whichever opened it.
  const [fetching, setFetching] = useState(
    updateOf !== undefined || previewOf !== undefined || installOf !== undefined,
  );
  const autoLoadDone = useRef(false);
  const locked = busy || !connected;
  const source = parsePluginSource(text);
  const updating = updateOf !== undefined;

  useEffect(() => {
    if (!connected || autoLoadDone.current) return;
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
      autoLoadDone.current = true;
      setFetching(false);
      if (result.ok) {
        setPreview(result.value);
        // The service refuses to re-fetch an agent-built plugin, so an update always has one.
        const fetchable = fetchableSource(result.value.source);
        if (fetchable) setText(pluginSourceText(fetchable));
      } else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [connected, installOf, onPreview, onPreviewUpdate, onReadPreview, previewOf, updateOf]);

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
    if (!preview || busy) return;
    setError('');
    void onInstall(preview.previewId).then((result) => {
      if (!result.ok) setError(result.error);
    });
  }

  const title = updating
    ? t('extensions.plugins.install.updateTitle', { name: updateName ?? updateOf })
    : t('extensions.plugins.install.title');
  const detected = source ? t(`extensions.plugins.install.detected.${source.kind}`) : '';
  return (
    <ExtensionPage
      label={title}
      title={title}
      description={t('extensions.plugins.install.description')}
      backLabel={t('extensions.plugins.page.back')}
      note={t('extensions.plugins.install.startsOff')}
      actions={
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
            {updating || preview?.existing
              ? t('extensions.plugins.install.updateAction')
              : t('extensions.plugins.install.installAction')}
          </Button>
        </>
      }
    >
      <form
        className="editor-fields"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!locked && !fetching && !updating) fetchPreview();
        }}
      >
        <div className="settings-field">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <Label htmlFor="plugin-install-source">{t('extensions.plugins.install.source')}</Label>
            {detected ? <span className="settings-field-note">{detected}</span> : null}
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <Input
              id="plugin-install-source"
              className="min-w-0 flex-1"
              value={text}
              disabled={!connected || updating}
              readOnly={busy || fetching}
              autoComplete="off"
              spellCheck={false}
              placeholder={t('extensions.plugins.install.sourcePlaceholder')}
              aria-invalid={Boolean(error) && !preview}
              aria-describedby={
                error ? 'plugin-install-error plugin-install-hint' : 'plugin-install-hint'
              }
              onChange={(event) => {
                setText(event.target.value);
                setPreview(null);
                setError('');
              }}
            />
            {/* The form's submit button, so Enter in the field fetches as well. */}
            <Button
              type="submit"
              variant="outline"
              disabled={!connected || updating}
              aria-disabled={busy || fetching || undefined}
              aria-busy={busy || fetching || undefined}
              className="aria-disabled:opacity-50"
            >
              <Download data-icon="inline-start" />
              {fetching
                ? t('extensions.plugins.install.fetching')
                : t('extensions.plugins.install.fetch')}
            </Button>
          </div>
          {error ? (
            <p id="plugin-install-error" role="alert" className="settings-inline-error">
              <CircleAlert aria-hidden />
              <span>{error}</span>
            </p>
          ) : null}
          <p id="plugin-install-hint" className="settings-field-note">
            {t('extensions.plugins.install.sourceHint')}
          </p>
        </div>
      </form>
      {preview ? (
        <PluginInstallPreviewView preview={preview} />
      ) : fetching ? (
        <ExtensionDetailStatus text={t('extensions.plugins.install.fetching')} />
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
