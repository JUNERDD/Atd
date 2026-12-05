import { useTranslation } from 'react-i18next';
import { pluginPermissionGroups, sameHook, type PluginInstallPreview } from '@atd/agent-contracts';
import {
  ExtensionDetailFields,
  ExtensionDetailSection,
  type DetailField,
} from './extension-detail-fields';
import { usePermissionLabels } from './plugin-permission-labels';
import { PermissionGroups } from './plugin-permission-rows';

/** Lines to review in full, one per line in monospace, under a small label. */
function ReviewLines({ label, lines }: { label: string; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs font-medium">{label}</p>
      <ul className="plugin-review-list">
        {lines.map((line, index) => (
          <li key={`${index}\n${line}`} className="font-mono">
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** How the runtime runs once installed: sandboxed, when it starts, whether it asks to stay. */
function useRuntimeFields(preview: PluginInstallPreview): DetailField[] {
  const { t, i18n } = useTranslation('plugins');
  const runtime = preview.review.runtime;
  if (!runtime) return [];
  const starts = new Intl.ListFormat(i18n.language, { type: 'disjunction' }).format(
    runtime.activation.map((activation) => t(`consent.install.activation.${activation}`)),
  );
  return [
    { label: t('consent.install.isolation'), value: t('consent.install.sandboxed') },
    ...(starts
      ? [
          {
            label: t('consent.install.starts'),
            value: t('consent.install.startsWhen', { list: starts }),
          },
        ]
      : []),
    {
      label: t('consent.install.background'),
      value: runtime.resident ? t('consent.install.resident') : t('consent.install.notResident'),
    },
    { label: t('consent.install.entry'), value: runtime.entry, mono: true },
  ];
}

/**
 * The install preview's permission sections (App / Install · Preview · Permissions): how its
 * runtime would run, everything it declares by tier with no switches (Atd asks for the consents
 * when the plugin is turned on; nothing runs during install), and the hosts it may reach and the
 * code it may run. For an update, what the user has not reviewed yet is marked New.
 */
export function PluginInstallPermissions({ preview }: { preview: PluginInstallPreview }) {
  const { t } = useTranslation('plugins');
  const { t: tSettings } = useTranslation('settings');
  const labels = usePermissionLabels();
  const runtimeFields = useRuntimeFields(preview);
  const { capabilities, hooks, runtime, netHosts, anyHost, stdio, urls, scripts } = preview.review;
  const { diff } = preview.permissions;
  const added = new Set(diff.capabilities.added.map((item) => item.op));
  const { groups, unsupported } = pluginPermissionGroups({
    capabilities,
    hooks,
    resident: runtime?.resident ? { granted: false } : undefined,
    reviewed: preview.existing
      ? {
          capabilities: capabilities.filter((item) => !added.has(item.op)),
          hooks: hooks.filter((hook) => !diff.hooks.added.some((next) => sameHook(next, hook))),
        }
      : undefined,
  });
  const hosts = anyHost ? [t('consent.anyHost'), ...netHosts.filter((h) => h !== '*')] : netHosts;
  const network = hosts.length + stdio.length + urls.length + scripts.length > 0;
  return (
    <>
      {runtimeFields.length ? (
        <ExtensionDetailSection label={t('consent.install.runtime')}>
          <ExtensionDetailFields fields={runtimeFields} />
        </ExtensionDetailSection>
      ) : null}
      <ExtensionDetailSection label={t('consent.section.title')}>
        {groups.length ? (
          <>
            <PermissionGroups groups={groups} labels={labels} />
            <p className="settings-field-note">{t('consent.install.note')}</p>
          </>
        ) : (
          <p className="settings-field-note">{t('consent.install.none')}</p>
        )}
        {unsupported.length ? (
          <p className="settings-field-note">
            {t('consent.unsupported', { list: unsupported.join(', ') })}
          </p>
        ) : null}
      </ExtensionDetailSection>
      {network ? (
        <ExtensionDetailSection label={t('consent.install.network')}>
          <p className="settings-field-note">{t('consent.install.networkDescription')}</p>
          <ReviewLines label={t('consent.install.hosts')} lines={hosts} />
          <ReviewLines
            label={tSettings('extensions.plugins.install.preview.stdio')}
            lines={stdio.map(
              (entry) => `${entry.name}: ${[entry.command, ...entry.args].join(' ')}`,
            )}
          />
          <ReviewLines
            label={tSettings('extensions.plugins.install.preview.urls')}
            lines={urls.map((entry) => `${entry.name}: ${entry.url}`)}
          />
          <ReviewLines
            label={tSettings('extensions.plugins.install.preview.scripts')}
            lines={scripts}
          />
        </ExtensionDetailSection>
      ) : null}
    </>
  );
}
