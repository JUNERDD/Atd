import { useId } from 'react';
import { Plus, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  hookModeMismatch,
  needsConsent,
  pluginPermissionGroups,
  type CapabilityTier,
  type PluginInstallPreview,
  type PluginPermissionEntry,
} from '@atd/agent-contracts';
import { cn } from '@atd/ui/lib/utils';
import './plugin-page-flow.css';
import { usePermissionLabels } from './plugin-permission-labels';
import { resolveLocaleText } from './plugin-preview-cache';

interface UpdateChangeRow {
  key: string;
  title: string;
  count?: number | undefined;
  description?: string | undefined;
  detail?: string | undefined;
  trailing?: string | undefined;
  tone?: 'amber' | 'muted' | undefined;
}

function codeKind(id: string) {
  const prefix = id.slice(0, id.indexOf(':'));
  return prefix === 'runtime' || prefix === 'tool' || prefix === 'command' || prefix === 'trigger'
    ? prefix
    : 'other';
}

function entryKey(entry: PluginPermissionEntry): string {
  if (entry.kind === 'module') return `module:${entry.module}`;
  return entry.kind === 'hook' ? `hook:${entry.event}:${entry.mode}` : 'resident';
}

function tierTone(tier: CapabilityTier): 'amber' | 'muted' {
  return tier === 'sensitive' ? 'amber' : 'muted';
}

/**
 * Calm Scheme A summary of concrete scope additions (`preview.permissions.diff`) that trigger
 * re-review on an update: newly added capabilities, extra network hosts, hooks, executable entry
 * points, and newly added content kinds (such as a plugin adding skills for the first time).
 */
export function PluginUpdateChanges({
  preview,
  name,
  language,
}: {
  preview: PluginInstallPreview;
  name: string;
  language: string;
}) {
  const { t } = useTranslation('settings');
  const { t: tPlugins } = useTranslation('plugins');
  const labels = usePermissionLabels();
  const headingId = useId();
  const { diff } = preview.permissions;
  const locales = preview.plugin.atd?.locales;

  const addedCaps = diff.capabilities.added.map((item) => ({
    ...item,
    purpose: resolveLocaleText(locales, item.purpose, language),
  }));
  const addedHooks = diff.hooks.added.filter((hook) => !hookModeMismatch(hook));
  const grouped = pluginPermissionGroups({ capabilities: addedCaps, hooks: addedHooks });

  const rows: UpdateChangeRow[] = [];

  for (const group of grouped.groups) {
    for (const entry of group.entries) {
      const description = labels.description(entry);
      const trailing =
        entry.kind === 'hook'
          ? `${tPlugins(`consent.badges.${group.tier}`)} · ${tPlugins('consent.badges.hook')}`
          : needsConsent(group.tier)
            ? tPlugins(`consent.badges.${group.tier}`)
            : undefined;
      rows.push({
        key: `perm:${group.tier}:${entryKey(entry)}`,
        title: labels.title(entry),
        description: description || undefined,
        detail: labels.detail(entry),
        trailing,
        tone: tierTone(group.tier),
      });
    }
  }

  const coveredHosts = new Set(addedCaps.flatMap((item) => item.hosts ?? []));
  const extraHosts = diff.hosts.added.filter((host) => !coveredHosts.has(host));
  if (extraHosts.length > 0) {
    rows.push({
      key: 'hosts:added',
      title: t('extensions.plugins.install.preview.newHosts'),
      detail: labels.hosts(extraHosts),
      trailing: tPlugins('consent.badges.grant'),
      tone: 'muted',
    });
  }

  for (const executable of diff.executables.added) {
    if (executable.startsWith('hook:')) continue;
    rows.push({
      key: `code:${executable}`,
      title: tPlugins(`consent.review.code.${codeKind(executable)}`),
      detail: executable,
      tone: 'muted',
    });
  }

  for (const kind of diff.kinds.added) {
    const count = preview.plugin.components.filter((item) => item.kind === kind).length;
    const title =
      kind === 'preset' ? tPlugins('presets.tab') : t(`extensions.plugins.kinds.${kind}`);
    rows.push({
      key: `kind:${kind}`,
      title,
      count: count > 0 ? count : undefined,
      description:
        count > 0
          ? tPlugins('consent.review.kindAddedCount', { count })
          : tPlugins('consent.review.kindAdded'),
      tone: 'muted',
    });
  }

  return (
    <section className="flex flex-col gap-2.5" aria-labelledby={headingId}>
      <div className="flex flex-col gap-0.5">
        <h2
          id={headingId}
          className="flex items-center gap-1.5 text-xs font-medium text-foreground"
        >
          <ShieldAlert className="size-3.5 shrink-0 text-status-amber" aria-hidden="true" />
          <span>{t('extensions.plugins.install.preview.changesTitle')}</span>
        </h2>
        <p className="text-xs text-pretty text-muted-foreground">
          {t('extensions.plugins.install.preview.changesDescription', { name })}
        </p>
      </div>
      {rows.length > 0 ? (
        <ul className="plugin-flow-group m-0 list-none p-0">
          {rows.map((row) => (
            <li key={row.key} className="plugin-flow-row plugin-flow-row-top">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <Plus
                  className={cn(
                    'mt-0.5 size-3.5 shrink-0',
                    row.tone === 'amber' ? 'text-status-amber' : 'text-status-blue',
                  )}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-sm font-medium text-foreground">
                      <span className="sr-only">{tPlugins('consent.review.markers.added')}: </span>
                      {row.title}
                    </span>
                    {row.count !== undefined ? (
                      <span className="plugin-text-subtle text-xs tabular-nums">{row.count}</span>
                    ) : null}
                  </div>
                  {row.description ? (
                    <p className="mt-0.5 text-xs text-muted-foreground">{row.description}</p>
                  ) : null}
                  {row.detail ? (
                    <p className="plugin-text-subtle mt-0.5 font-mono text-xs break-all">
                      {row.detail}
                    </p>
                  ) : null}
                </div>
              </div>
              {row.trailing ? (
                <span
                  className={cn(
                    'shrink-0 text-xs',
                    row.tone === 'amber' ? 'text-status-amber' : 'plugin-text-subtle',
                  )}
                >
                  {row.trailing}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
