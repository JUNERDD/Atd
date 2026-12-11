import { useId } from 'react';
import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginInstallPreview, PluginSummary } from '@atd/agent-contracts';
import type { DetailField } from './extension-detail-fields';
import { PluginDetailPresentation } from './plugin-detail-presentation';
import { hasInstallAccessDetails } from './plugin-install-model';
import { PluginInstallPermissions } from './plugin-install-permissions';
import { PluginMetadataDisclosure } from './plugin-metadata-disclosure';
import './plugin-page-flow.css';
import { PluginPreinstallTabs, type PluginPreinstallExtraTab } from './plugin-preinstall-tabs';
import { fetchableSource, pluginSourceText } from './plugin-rows';
import { PluginStatusAlerts } from './plugin-status';
import { PluginUpdateChanges } from './plugin-update-changes';
import { usePluginLabels } from './use-plugin-labels';

type PluginDiagnostic = PluginSummary['diagnostics'][number];
const DIAGNOSTIC_ICON = { error: CircleAlert, warning: TriangleAlert, info: Info } as const;

function detailField(label: string, value: string | null | undefined, mono = false) {
  return value ? ({ label, value, ...(mono ? { mono: true } : {}) } satisfies DetailField) : null;
}

function PreviewDiagnostics({
  label,
  diagnostics,
}: {
  label: string;
  diagnostics: readonly PluginDiagnostic[];
}) {
  const { t } = useTranslation('settings');
  const headingId = useId();
  if (!diagnostics.length) return null;
  return (
    <section className="flex flex-col gap-2" aria-labelledby={headingId}>
      <h2 id={headingId} className="text-xs font-medium text-foreground">
        {label}
      </h2>
      <ul className="plugin-flow-group m-0 list-none p-0">
        {diagnostics.map((diagnostic, index) => {
          const Icon = DIAGNOSTIC_ICON[diagnostic.level];
          const where = diagnostic.component
            ? `${diagnostic.component.kind} ${diagnostic.component.name}`
            : (diagnostic.path ?? '');
          return (
            <li
              key={`${diagnostic.code}\n${where}\n${index}`}
              className="plugin-flow-row plugin-flow-row-top"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <Icon
                  className={
                    diagnostic.level === 'error'
                      ? 'mt-0.5 size-3.5 shrink-0 text-destructive'
                      : 'mt-0.5 size-3.5 shrink-0 text-muted-foreground'
                  }
                  aria-label={t(`extensions.plugins.diagnosticLevel.${diagnostic.level}`)}
                />
                <div className="min-w-0 flex-1 text-xs wrap-anywhere text-muted-foreground">
                  <p className="text-foreground">{diagnostic.message}</p>
                  {where ? (
                    <p className="plugin-text-subtle mt-0.5 font-mono break-all">{where}</p>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PreviewConfigRows({ options }: { options: PluginInstallPreview['plugin']['userConfig'] }) {
  const { t } = useTranslation('plugins');
  return (
    <div className="plugin-flow-group">
      {options.map((option) => (
        <div key={option.key} className="plugin-flow-row">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-sm font-medium text-foreground">
                {option.title || option.key}
              </span>
              {option.required ? (
                <span className="plugin-text-subtle text-xs">{t('settings.requiredLabel')}</span>
              ) : null}
            </div>
            {option.description ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{option.description}</p>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Quiet Scheme A bottom metadata footer for a fetched install/update preview. */
export function PluginPreviewMetadataFooter({ preview }: { preview: PluginInstallPreview }) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  const { manifest } = preview.plugin;
  const fetchable = fetchableSource(preview.source);
  const rawPinned = preview.resolved.commit ?? preview.resolved.version;
  const pinned =
    rawPinned && rawPinned !== manifest.version && rawPinned !== preview.revision
      ? rawPinned
      : null;

  const summaryParts = [
    labels.source(preview.source.kind),
    manifest.license || null,
    manifest.author?.name || null,
  ].filter((part): part is string => Boolean(part));

  const technicalFields = [
    detailField(t('extensions.plugins.install.preview.plugin'), manifest.name, true),
    detailField(
      t('extensions.plugins.page.source'),
      fetchable ? pluginSourceText(fetchable) : labels.source(preview.source.kind),
      Boolean(fetchable),
    ),
    detailField(
      t('extensions.plugins.page.format'),
      t(`extensions.plugins.format.${preview.plugin.format}`),
    ),
    ...(manifest.license
      ? []
      : [
          detailField(
            t('extensions.plugins.page.license'),
            t('extensions.plugins.install.preview.noLicense'),
          ),
        ]),
    ...(preview.existing
      ? [
          detailField(
            t('extensions.plugins.install.preview.currentRevision'),
            preview.existing.revision.slice(0, 12),
            true,
          ),
          detailField(
            t('extensions.plugins.install.preview.targetRevision'),
            preview.revision.slice(0, 12),
            true,
          ),
        ]
      : []),
    detailField(t('extensions.plugins.page.pinned'), pinned, true),
    detailField(
      t('extensions.plugins.install.preview.integrity'),
      preview.resolved.integrity,
      true,
    ),
  ].filter((field) => field !== null);

  return (
    <PluginMetadataDisclosure
      summaryParts={summaryParts}
      fields={technicalFields}
      note={t('extensions.plugins.install.preview.trust')}
    />
  );
}

/**
 * Calm Scheme A preview of a fetched plugin bundle: surfaces engine incompatibility and concrete
 * scope additions first, presents included components in the same underline tabs as the plugin
 * detail page, keeps fresh-install permissions visible inline while folding existing update
 * permissions into the Runtime & permissions tab, and tucks technical provenance under the quiet
 * borderless metadata disclosure footer.
 */
export function PluginInstallPreviewView({
  preview,
  displayName,
  updating = false,
}: {
  preview: PluginInstallPreview;
  displayName?: string | undefined;
  /** True when inside the dedicated Update page so the redundant "already installed" notice is omitted. */
  updating?: boolean | undefined;
}) {
  const { t, i18n } = useTranslation('settings');
  const accessHeadingId = useId();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const { manifest, components, userConfig, diagnostics } = preview.plugin;
  const name = displayName || manifest.displayName || manifest.name;
  const isExisting = Boolean(preview.existing);
  const hasAccess = hasInstallAccessDetails(preview);
  const presentation = isExisting ? undefined : preview.plugin.atd?.detail;

  const extraTabs: PluginPreinstallExtraTab[] = [];
  if (userConfig.length > 0) {
    extraTabs.push({
      id: 'config',
      label: t('extensions.plugins.install.preview.configTab'),
      count: userConfig.length,
      content: <PreviewConfigRows options={userConfig} />,
    });
  }
  if (isExisting && hasAccess) {
    extraTabs.push({
      id: 'access',
      label: t('extensions.plugins.page.accessTab'),
      content: <PluginInstallPermissions preview={preview} />,
    });
  }

  const hasTabs = components.length > 0 || extraTabs.length > 0 || presentation !== undefined;

  return (
    <div className="flex flex-col gap-5">
      <PluginStatusAlerts name={name} engine={preview.engine} />
      {!updating && preview.existing ? (
        <div className="plugin-notice-bar">
          <span>{t('extensions.plugins.install.preview.existingBanner', { name })}</span>
        </div>
      ) : null}
      {preview.existing && preview.permissions.needsReview ? (
        <PluginUpdateChanges preview={preview} name={name} language={language} />
      ) : null}
      {hasTabs ? (
        <PluginPreinstallTabs
          pluginId={manifest.name}
          components={components}
          locales={preview.plugin.atd?.locales}
          language={language}
          extraTabs={extraTabs}
          overview={
            presentation ? (
              <PluginDetailPresentation presentation={presentation} language={language} />
            ) : undefined
          }
        />
      ) : !hasAccess ? (
        <p className="text-xs text-muted-foreground">{t('extensions.plugins.page.noItems')}</p>
      ) : null}
      {!isExisting && hasAccess ? (
        <section className="flex flex-col gap-2" aria-labelledby={accessHeadingId}>
          <h2 id={accessHeadingId} className="text-xs font-medium text-foreground">
            {t('extensions.plugins.page.accessTab')}
          </h2>
          <PluginInstallPermissions preview={preview} />
        </section>
      ) : null}
      <PreviewDiagnostics
        label={t('extensions.plugins.page.diagnostics')}
        diagnostics={diagnostics}
      />
      {!isExisting && preview.source.kind !== 'catalog' ? (
        <p className="plugin-security-note">
          <span>{t('extensions.plugins.install.preview.untrustedNotice')}</span>
        </p>
      ) : null}
      <PluginPreviewMetadataFooter preview={preview} />
    </div>
  );
}
