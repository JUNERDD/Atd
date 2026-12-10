import { CircleAlert, Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Input } from '@atd/ui/components/input';
import { Label } from '@atd/ui/components/label';
import type { PluginSourceSpec } from './plugin-rows';

/** Source entry form shown only when installing manually from a marketplace link, folder, Git, or npm. */
export function PluginInstallSourceForm({
  text,
  source,
  connected,
  busy,
  fetching,
  hasPreview,
  error,
  onChange,
  onSubmit,
}: {
  text: string;
  source: PluginSourceSpec | null;
  connected: boolean;
  busy: boolean;
  fetching: boolean;
  hasPreview: boolean;
  error: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation('settings');
  const detected = source ? t(`extensions.plugins.install.detected.${source.kind}`) : '';
  return (
    <form
      className="editor-fields"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (connected && !busy && !fetching) onSubmit();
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
            disabled={!connected}
            readOnly={busy || fetching}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('extensions.plugins.install.sourcePlaceholder')}
            aria-invalid={Boolean(error) && !hasPreview}
            aria-describedby={
              error ? 'plugin-install-error plugin-install-hint' : 'plugin-install-hint'
            }
            onChange={(event) => onChange(event.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!connected}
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
  );
}
