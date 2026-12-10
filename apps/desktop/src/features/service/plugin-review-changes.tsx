import { Minus, Pencil, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  capabilityModuleOf,
  isCapabilityModuleId,
  needsConsent,
  type CapabilityTier,
  type PluginPermissionChange,
  type PluginSummary,
} from '@atd/agent-contracts';
import { cn } from '@atd/ui/lib/utils';
import './plugin-page-flow.css';
import { usePermissionLabels, type PermissionLabels } from './plugin-permission-labels';
import type { ReviewComponentKind } from './plugin-review-model';

const MARKERS = { added: Plus, removed: Minus, changed: Pencil } as const;

/** The code a change adds or drops, named by what runs it (`runtime:`, `tool:`, …). */
function codeKind(id: string) {
  const prefix = id.slice(0, id.indexOf(':'));
  return prefix === 'runtime' || prefix === 'tool' || prefix === 'command' || prefix === 'trigger'
    ? prefix
    : 'other';
}

/** Risk-descending order: sensitive → permissions → hooks → code → content kinds → removed. */
function changePriority(change: PluginPermissionChange): number {
  if (change.change === 'removed') return 5;
  if (change.tier === 'sensitive') return 0;
  if (change.section === 'permissions') return 1;
  if (change.section === 'hooks') return 2;
  if (change.section === 'code') return 3;
  return 4;
}

function tierTone(tier: CapabilityTier | undefined): 'amber' | 'muted' {
  return tier === 'sensitive' ? 'amber' : 'muted';
}

function formatHostChanges(
  from: readonly string[],
  to: readonly string[],
  labels: PermissionLabels,
): string {
  const added = to
    .filter((host) => !from.includes(host))
    .map((host) => `+ ${labels.hosts([host])}`);
  const removed = from
    .filter((host) => !to.includes(host))
    .map((host) => `− ${labels.hosts([host])}`);
  return [...added, ...removed].join(', ');
}

function useReviewKindLabel() {
  const { t: tPlugins } = useTranslation('plugins');
  const { t: tSettings } = useTranslation('settings');
  return (kind: ReviewComponentKind) =>
    kind === 'preset' ? tPlugins('presets.tab') : tSettings(`extensions.plugins.kinds.${kind}`);
}

interface ReviewRowView {
  title: string;
  count?: number | undefined;
  description?: string | undefined;
  detail?: string | undefined;
  trailing?: string | undefined;
  tone: 'amber' | 'muted';
}

function useReviewRowView(counts?: PluginSummary['counts']) {
  const { t } = useTranslation('plugins');
  const labels = usePermissionLabels();
  const kindLabel = useReviewKindLabel();

  return (change: PluginPermissionChange): ReviewRowView => {
    const removed = change.change === 'removed';
    if (change.section === 'hooks' && change.hook) {
      const { event, mode, scopes } = change.hook;
      const hook = {
        kind: 'hook' as const,
        event,
        mode,
        ...(scopes ? { scopes } : {}),
        tier: 'grant' as const,
        reviewed: true,
      };
      const trailing = removed
        ? t('consent.review.markers.removed')
        : change.tier
          ? `${t(`consent.badges.${change.tier}`)} · ${t('consent.badges.hook')}`
          : t('consent.badges.hook');
      return {
        title: labels.hook(change.id),
        description: labels.description(hook),
        detail: labels.detail(hook),
        trailing,
        tone: removed ? 'muted' : tierTone(change.tier),
      };
    }
    if (change.section === 'permissions') {
      const moduleId = capabilityModuleOf(change.id);
      const from = change.from ?? [];
      const to = change.to ?? [];
      const hosts =
        change.change === 'changed'
          ? formatHostChanges(from, to, labels)
          : to.length
            ? labels.hosts(to)
            : '';
      return {
        title: isCapabilityModuleId(moduleId) ? labels.module(moduleId) : change.id,
        description: change.purpose || undefined,
        detail: hosts ? `${change.id} · ${hosts}` : change.id,
        trailing: removed
          ? t('consent.review.markers.removed')
          : change.tier && needsConsent(change.tier)
            ? t(`consent.badges.${change.tier}`)
            : undefined,
        tone: removed ? 'muted' : tierTone(change.tier),
      };
    }
    if (change.section === 'code') {
      return {
        title: t(`consent.review.code.${codeKind(change.id)}`),
        detail: change.id,
        trailing: removed ? t('consent.review.markers.removed') : undefined,
        tone: 'muted',
      };
    }
    const kind = change.kind;
    const title = kind ? kindLabel(kind) : t('consent.review.kind');
    const rawCount = kind && !removed ? counts?.[kind] : undefined;
    const count = rawCount && rawCount > 0 ? rawCount : undefined;
    const description = removed
      ? t('consent.review.kindRemoved')
      : count !== undefined
        ? t('consent.review.kindAddedCount', { count })
        : t('consent.review.kindAdded');
    return {
      title,
      count,
      description,
      trailing: removed ? t('consent.review.markers.removed') : undefined,
      tone: 'muted',
    };
  };
}

/**
 * Calm Scheme A diff rows for the plugin re-review sheet: flattens all scope changes into one
 * risk-sorted `.plugin-flow-group`, translating content kinds into localized names + counts
 * instead of raw internal enums.
 */
export function PluginReviewChangeList({
  changes,
  counts,
}: {
  changes: readonly PluginPermissionChange[];
  counts?: PluginSummary['counts'] | undefined;
}) {
  const { t } = useTranslation('plugins');
  const buildRow = useReviewRowView(counts);
  if (!changes.length) {
    return <p className="text-xs text-muted-foreground">{t('consent.review.empty')}</p>;
  }
  const ordered = changes
    .map((change, index) => ({ change, index, priority: changePriority(change) }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index);

  return (
    <ul className="plugin-flow-group m-0 list-none p-0">
      {ordered.map(({ change }) => {
        const row = buildRow(change);
        const Marker = MARKERS[change.change];
        const markerClass =
          change.change === 'removed'
            ? 'text-muted-foreground'
            : change.change === 'changed' || row.tone === 'amber'
              ? 'text-status-amber'
              : 'text-status-blue';
        return (
          <li
            key={`${change.section}\n${change.change}\n${change.id}`}
            className="plugin-flow-row plugin-flow-row-top"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <Marker className={cn('mt-0.5 size-3.5 shrink-0', markerClass)} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="text-sm font-medium text-foreground">
                    <span className="sr-only">
                      {t(`consent.review.markers.${change.change}`)}:{' '}
                    </span>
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
        );
      })}
    </ul>
  );
}
