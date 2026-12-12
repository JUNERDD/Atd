import { useTranslation } from 'react-i18next';
import {
  pluginPermissionGroups,
  sameHook,
  type PluginInstallPreview,
  type PluginPermissionEntry,
} from '@atd/agent-contracts';
import { cn } from '@atd/ui/lib/utils';
import './plugin-page-flow.css';
import { usePermissionLabels } from './plugin-permission-labels';
import { resolveLocaleText } from './plugin-preview-cache';

function permissionKey(entry: PluginPermissionEntry): string {
  if (entry.kind === 'module') return `module:${entry.module}`;
  return entry.kind === 'hook' ? `hook:${entry.event}:${entry.mode}` : 'resident';
}

function isReviewed(entry: PluginPermissionEntry): boolean {
  if (entry.kind === 'module') return entry.ops.every((op) => op.reviewed);
  return entry.kind === 'hook' ? entry.reviewed : true;
}

function DisclosureRows({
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

/**
 * Flat Scheme A permissions, runtime, and network/code disclosure for `PluginInstallPreviewView`:
 * replaces legacy nested section cards with one hairline-divided `.plugin-flow-group`, matching
 * `PluginAccessTab` and `ConnectReviewStep`.
 */
export function PluginInstallPermissions({ preview }: { preview: PluginInstallPreview }) {
  const { t, i18n } = useTranslation('plugins');
  const { t: tSettings } = useTranslation('settings');
  const labels = usePermissionLabels();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const locales = preview.plugin.atd?.locales;
  const {
    capabilities: rawCapabilities,
    hooks,
    runtime,
    netHosts,
    anyHost,
    stdio,
    urls,
    scripts,
  } = preview.review;
  const capabilities = rawCapabilities.map((item) => ({
    ...item,
    purpose: resolveLocaleText(locales, item.purpose, language),
  }));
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

  const hasMcpComponent = preview.plugin.components.some((item) => item.kind === 'mcp');
  const hosts = anyHost ? [t('consent.anyHost'), ...netHosts.filter((h) => h !== '*')] : netHosts;
  const networkRows = [
    { label: t('consent.install.hosts'), lines: hosts, mono: true },
    {
      label: tSettings('extensions.plugins.install.preview.stdio'),
      lines: stdio.map((entry) => `${entry.name}: ${[entry.command, ...entry.args].join(' ')}`),
      mono: true,
    },
    ...(hasMcpComponent
      ? []
      : [
          {
            label: tSettings('extensions.plugins.install.preview.urls'),
            lines: urls.map((entry) => `${entry.name}: ${entry.url}`),
            mono: true,
          },
        ]),
    {
      label: tSettings('extensions.plugins.install.preview.scripts'),
      lines: scripts,
      mono: true,
    },
  ].filter((row) => row.lines.length > 0);

  const hasRows =
    groups.length > 0 || unsupported.length > 0 || runtimeRows.length > 0 || networkRows.length > 0;
  if (!hasRows) return null;

  return (
    <div className="flex flex-col gap-2">
      <div className="plugin-flow-group">
        {groups.flatMap((group) =>
          group.entries.map((entry) => {
            const description = labels.description(entry);
            return (
              <div
                key={`${group.tier}:${permissionKey(entry)}`}
                className="plugin-flow-row plugin-flow-row-top"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-sm font-medium text-foreground">
                      {labels.title(entry)}
                    </span>
                    {!isReviewed(entry) ? (
                      <span className="text-xs text-status-blue">{t('consent.badges.new')}</span>
                    ) : null}
                    {entry.kind === 'hook' ? (
                      <span className="plugin-text-subtle text-xs">
                        · {t('consent.badges.hook')}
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
                  className={cn(
                    'shrink-0 text-xs',
                    group.tier === 'sensitive' ? 'text-status-amber' : 'plugin-text-subtle',
                  )}
                >
                  {t(`consent.badges.${group.tier}`)}
                </span>
              </div>
            );
          }),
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
            <DisclosureRows rows={runtimeRows} />
          </div>
        ) : null}
        {networkRows.length > 0 ? (
          <div className="plugin-flow-row-stack">
            <p className="text-xs font-medium text-foreground">{t('consent.install.network')}</p>
            <p className="text-xs text-muted-foreground">
              {t('consent.install.networkDescription')}
            </p>
            <DisclosureRows rows={networkRows} />
          </div>
        ) : null}
      </div>
      {groups.length > 0 && !preview.existing ? (
        <p className="text-xs text-muted-foreground">{t('consent.install.note')}</p>
      ) : null}
    </div>
  );
}
