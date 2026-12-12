import { CircleAlert, Info, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  pluginPermissionGroups,
  sameHook,
  type PluginInstallPreview,
  type PluginPermissionEntry,
  type PluginSummary,
} from '@atd/agent-contracts';
import { Alert, AlertDescription } from '@atd/ui/components/alert';
import { FlowActionRow, StepInlineError, type ConnectController } from './plugin-connect-steps';
import { usePermissionLabels } from './plugin-permission-labels';
import { PluginStatusAlerts } from './plugin-status';

type PluginDiagnostic = PluginSummary['diagnostics'][number];

const DIAGNOSTIC_ICON = { error: CircleAlert, warning: TriangleAlert, info: Info } as const;

function permissionKey(entry: PluginPermissionEntry): string {
  if (entry.kind === 'module') return `module:${entry.module}`;
  return entry.kind === 'hook' ? `hook:${entry.event}:${entry.mode}` : 'resident';
}

function isReviewed(entry: PluginPermissionEntry): boolean {
  if (entry.kind === 'module') return entry.ops.every((op) => op.reviewed);
  return entry.kind === 'hook' ? entry.reviewed : true;
}

function ReviewDisclosureRows({
  rows,
}: {
  rows: readonly { label: string; lines: readonly string[]; mono?: boolean }[];
}) {
  const nonEmpty = rows.filter((row) => row.lines.length > 0);
  if (!nonEmpty.length) return null;
  return (
    <dl className="plugin-preinstall-list" data-layout="review">
      {nonEmpty.map((row) => (
        <div key={row.label} className="plugin-preinstall-row">
          <dt className="plugin-preinstall-kind">{row.label}</dt>
          <dd className="m-0 flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
            {row.lines.map((line, index) => (
              <span
                key={`${index}\n${line}`}
                className={row.mono ? 'font-mono break-all' : 'wrap-anywhere'}
              >
                {line}
              </span>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ReviewDiagnosticsRow({
  label,
  diagnostics,
}: {
  label: string;
  diagnostics: readonly PluginDiagnostic[];
}) {
  const { t } = useTranslation('settings');
  if (!diagnostics.length) return null;
  return (
    <div className="plugin-flow-row-stack">
      <p className="text-xs font-medium text-foreground">{label}</p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs text-muted-foreground">
        {diagnostics.map((diagnostic, index) => {
          const Icon = DIAGNOSTIC_ICON[diagnostic.level];
          const where = diagnostic.component
            ? `${diagnostic.component.kind} ${diagnostic.component.name}`
            : (diagnostic.path ?? '');
          return (
            <li
              key={`${diagnostic.code}\n${where}\n${index}`}
              className="flex min-w-0 items-start gap-2"
            >
              <Icon
                className={
                  diagnostic.level === 'error'
                    ? 'mt-0.5 size-3.5 shrink-0 text-destructive'
                    : 'mt-0.5 size-3.5 shrink-0 text-muted-foreground'
                }
                aria-label={t(`extensions.plugins.diagnosticLevel.${diagnostic.level}`)}
              />
              <div className="min-w-0 wrap-anywhere">
                <p>{diagnostic.message}</p>
                {where ? <p className="plugin-text-subtle font-mono break-all">{where}</p> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ReviewPreviewRows({ preview }: { preview: PluginInstallPreview }) {
  const { t, i18n } = useTranslation('plugins');
  const { t: tSettings } = useTranslation('settings');
  const labels = usePermissionLabels();
  const { manifest, diagnostics } = preview.plugin;
  const name = manifest.displayName || manifest.name;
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

  const hasAlerts = Boolean((preview.engine && !preview.engine.compatible) || preview.existing);
  const starts = runtime
    ? new Intl.ListFormat(i18n.language, { type: 'disjunction' }).format(
        runtime.activation.map((activation) => t(`consent.install.activation.${activation}`)),
      )
    : '';
  const runtimeRows = runtime
    ? [
        { label: t('consent.install.isolation'), lines: [t('consent.install.sandboxed')] },
        ...(starts
          ? [
              {
                label: t('consent.install.starts'),
                lines: [t('consent.install.startsWhen', { list: starts })],
              },
            ]
          : []),
        {
          label: t('consent.install.background'),
          lines: [
            runtime.resident ? t('consent.install.resident') : t('consent.install.notResident'),
          ],
        },
        { label: t('consent.install.entry'), lines: [runtime.entry], mono: true },
      ]
    : [];
  const hosts = anyHost ? [t('consent.anyHost'), ...netHosts.filter((h) => h !== '*')] : netHosts;
  const networkRows = [
    { label: t('consent.install.hosts'), lines: hosts, mono: true },
    {
      label: tSettings('extensions.plugins.install.preview.stdio'),
      lines: stdio.map((entry) => `${entry.name}: ${[entry.command, ...entry.args].join(' ')}`),
      mono: true,
    },
    {
      label: tSettings('extensions.plugins.install.preview.urls'),
      lines: urls.map((entry) => `${entry.name}: ${entry.url}`),
      mono: true,
    },
    {
      label: tSettings('extensions.plugins.install.preview.scripts'),
      lines: scripts,
      mono: true,
    },
  ].filter((row) => row.lines.length > 0);

  return (
    <>
      {hasAlerts ? (
        <div className="plugin-flow-row-stack">
          <PluginStatusAlerts name={name} engine={preview.engine} />
          {preview.existing && preview.permissions.needsReview ? (
            <Alert>
              <ShieldAlert />
              <AlertDescription>
                {tSettings('extensions.plugins.install.preview.needsReview', { name })}
              </AlertDescription>
            </Alert>
          ) : null}
          {preview.existing ? (
            <Alert>
              <AlertDescription>
                {tSettings('extensions.plugins.install.preview.updatesExisting', {
                  name,
                  revision: preview.existing.revision.slice(0, 12),
                })}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>
      ) : null}
      {groups.length > 0 ? (
        groups.flatMap((group) =>
          group.entries.map((entry) => {
            const description = labels.description(entry);
            return (
              <div
                key={`${group.tier}:${permissionKey(entry)}`}
                className="plugin-flow-row plugin-flow-row-top"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-foreground">
                    <span>{labels.title(entry)}</span>
                    {!isReviewed(entry) ? (
                      <span className="font-normal text-status-blue">
                        {t('consent.badges.new')}
                      </span>
                    ) : null}
                    {entry.kind === 'hook' ? (
                      <span className="plugin-text-subtle font-normal">
                        {t('consent.badges.hook')}
                      </span>
                    ) : null}
                  </div>
                  {description ? (
                    <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
                  ) : null}
                  <p className="plugin-text-subtle mt-0.5 font-mono text-xs break-all">
                    {labels.detail(entry)}
                  </p>
                </div>
                <span
                  className={
                    group.tier === 'sensitive'
                      ? 'shrink-0 text-xs text-status-amber'
                      : 'plugin-text-subtle shrink-0 text-xs'
                  }
                >
                  {t(`consent.badges.${group.tier}`)}
                </span>
              </div>
            );
          }),
        )
      ) : (
        <div className="plugin-flow-row">
          <p className="text-xs text-muted-foreground">{t('consent.install.none')}</p>
        </div>
      )}
      {unsupported.length > 0 ? (
        <div className="plugin-flow-row">
          <p className="text-xs text-muted-foreground">
            {t('consent.unsupported', { list: unsupported.join(', ') })}
          </p>
        </div>
      ) : null}
      {runtimeRows.length > 0 ? (
        <div className="plugin-flow-row-stack">
          <p className="text-xs font-medium text-foreground">{t('consent.install.runtime')}</p>
          <ReviewDisclosureRows rows={runtimeRows} />
        </div>
      ) : null}
      {networkRows.length > 0 ? (
        <div className="plugin-flow-row-stack">
          <p className="text-xs font-medium text-foreground">{t('consent.install.network')}</p>
          <p className="text-xs text-muted-foreground">{t('consent.install.networkDescription')}</p>
          <ReviewDisclosureRows rows={networkRows} />
        </div>
      ) : null}
      <ReviewDiagnosticsRow
        label={tSettings('extensions.plugins.page.diagnostics')}
        diagnostics={diagnostics}
      />
      <div className="plugin-flow-footer-row">
        <span className="plugin-text-subtle text-xs">
          {tSettings('extensions.plugins.install.preview.trust')}
        </span>
      </div>
    </>
  );
}

/**
 * Flat Scheme A permission-review rows inside `.plugin-flow-group` for L2–L4 bundles: lists
 * declared permissions by tier, runtime, network/stdio/scripts disclosures, diagnostics, and trust
 * note without repeating header/footer metadata or pre-install contents.
 */
export function ConnectReviewStep({
  c,
  disabled = false,
}: {
  c: ConnectController;
  disabled?: boolean;
}) {
  const { t } = useTranslation('plugins');
  const label = c.busy
    ? t('connect.review.installing')
    : t('connect.review.install', { name: c.title });
  return (
    <>
      <FlowActionRow
        title={t('connect.review.title')}
        description={t('connect.review.subtitle')}
        disabled={disabled}
        primary={{
          label,
          busy: c.busy,
          disabled: !c.preview,
          onClick: () => void c.handleReviewInstall(),
        }}
      />
      {c.preview ? <ReviewPreviewRows preview={c.preview} /> : null}
      {c.inlineError ? (
        <div className="plugin-flow-row">
          <StepInlineError message={c.inlineError} />
        </div>
      ) : null}
    </>
  );
}
