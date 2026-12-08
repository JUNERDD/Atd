import { ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginInstallPreview } from '@atd/agent-contracts';
import { Alert, AlertDescription } from '@atd/ui/components/alert';
import {
  ExtensionDetailFields,
  ExtensionDetailSection,
  type DetailField,
} from './extension-detail-fields';
import { PluginDiagnostics } from './plugin-diagnostics';
import { PluginInstallPermissions } from './plugin-install-permissions';
import { fetchableSource, pluginSourceText } from './plugin-rows';
import { PluginStatusAlerts } from './plugin-status';
import { COMPONENT_KINDS, usePluginLabels } from './use-plugin-labels';
import './plugin-preview.css';

/**
 * What installing a fetched bundle would add, for the user to confirm: the manifest, its contents
 * by kind, its runtime, the permissions it declares by tier, the hosts it may reach and the
 * programs, servers and scripts it may run (`PluginInstallPermissions`), what the app does not
 * import, and the only integrity the formats give (the pinned Git commit or npm tarball hash).
 * Installing approves what it declares; the consents are asked when it is turned on. Confirming a
 * bundle already installed updates it, and an update that asks for more runs with only what was
 * approved until its changes are reviewed. A plugin whose engine range rejects this app installs
 * but cannot be turned on.
 */
export function PluginInstallPreviewView({ preview }: { preview: PluginInstallPreview }) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  const { manifest, components, userConfig } = preview.plugin;
  const name = manifest.displayName || manifest.name;
  const pinned = preview.resolved.commit ?? preview.resolved.version;
  const fetchable = fetchableSource(preview.source);
  const fields: DetailField[] = [
    { label: t('extensions.plugins.install.preview.plugin'), value: name },
    ...(manifest.version
      ? [{ label: t('extensions.plugins.page.version'), value: manifest.version }]
      : []),
    {
      label: t('extensions.plugins.page.format'),
      value: t(`extensions.plugins.format.${preview.plugin.format}`),
    },
    {
      label: t('extensions.plugins.page.license'),
      value: manifest.license || t('extensions.plugins.install.preview.noLicense'),
    },
    ...(manifest.author?.name
      ? [{ label: t('extensions.plugins.install.preview.author'), value: manifest.author.name }]
      : []),
    {
      label: t('extensions.plugins.page.source'),
      value: fetchable ? pluginSourceText(fetchable) : labels.source(preview.source.kind),
      mono: Boolean(fetchable),
    },
    ...(pinned ? [{ label: t('extensions.plugins.page.pinned'), value: pinned, mono: true }] : []),
    ...(preview.resolved.integrity
      ? [
          {
            label: t('extensions.plugins.install.preview.integrity'),
            value: preview.resolved.integrity,
            mono: true,
          },
        ]
      : []),
  ];
  const contents: DetailField[] = COMPONENT_KINDS.flatMap((kind) => {
    const names = components.filter((item) => item.kind === kind).map((item) => item.name);
    return names.length
      ? [{ label: labels.count(kind, names.length), value: names.join(', '), mono: true }]
      : [];
  });
  if (userConfig.length)
    contents.push({
      label: t('extensions.plugins.config.title'),
      value: userConfig.map((option) => option.title || option.key).join(', '),
    });
  return (
    <>
      <PluginStatusAlerts name={name} engine={preview.engine} />
      {preview.existing && preview.permissions.needsReview ? (
        <Alert>
          <ShieldAlert />
          <AlertDescription>
            {t('extensions.plugins.install.preview.needsReview', { name })}
          </AlertDescription>
        </Alert>
      ) : null}
      {preview.existing ? (
        <Alert>
          <AlertDescription>
            {t('extensions.plugins.install.preview.updatesExisting', {
              name,
              revision: preview.existing.revision.slice(0, 12),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
      <ExtensionDetailSection label={t('extensions.plugins.install.preview.title')}>
        {manifest.description ? (
          <p className="settings-field-note">{manifest.description}</p>
        ) : null}
        <ExtensionDetailFields fields={fields} />
      </ExtensionDetailSection>
      <ExtensionDetailSection label={t('extensions.plugins.install.preview.contents')}>
        {contents.length ? (
          <ExtensionDetailFields fields={contents} />
        ) : (
          <p className="settings-field-note">{t('extensions.plugins.page.noItems')}</p>
        )}
      </ExtensionDetailSection>
      <PluginInstallPermissions preview={preview} />
      <PluginDiagnostics
        label={t('extensions.plugins.page.diagnostics')}
        diagnostics={preview.plugin.diagnostics}
      />
      <p className="settings-field-note">{t('extensions.plugins.install.preview.trust')}</p>
    </>
  );
}
