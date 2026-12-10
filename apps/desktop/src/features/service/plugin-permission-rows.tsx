import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  needsConsent,
  type CapabilityTier,
  type PluginPermissionEntry,
  type PluginPermissionGroup,
} from '@atd/agent-contracts';
import { cn } from '@atd/ui/lib/utils';
import './plugin-page-flow.css';
import { ENTRY_ICONS, MODULE_ICONS, type PermissionLabels } from './plugin-permission-labels';

/** A row's identity among its group's rows. */
function permissionKey(entry: PluginPermissionEntry): string {
  if (entry.kind === 'module') return `module:${entry.module}`;
  return entry.kind === 'hook' ? `hook:${entry.event}:${entry.mode}` : 'resident';
}

/** Whether the user reviewed what the row asks for; an unreviewed one does not run yet. */
function isReviewed(entry: PluginPermissionEntry): boolean {
  if (entry.kind === 'module') return entry.ops.every((op) => op.reviewed);
  return entry.kind === 'hook' ? entry.reviewed : true;
}

function PermissionRow({
  tier,
  entry,
  labels,
  control,
}: {
  tier: CapabilityTier;
  entry: PluginPermissionEntry;
  labels: PermissionLabels;
  control?: ReactNode;
}) {
  const { t } = useTranslation('plugins');
  const Icon = entry.kind === 'module' ? MODULE_ICONS[entry.module] : ENTRY_ICONS[entry.kind];
  const description = labels.description(entry);
  const sensitive = tier === 'sensitive';
  const trailingLabel =
    control !== undefined
      ? null
      : entry.kind === 'hook'
        ? `${t(`consent.badges.${tier}`)} · ${t('consent.badges.hook')}`
        : needsConsent(tier)
          ? t(`consent.badges.${tier}`)
          : null;

  return (
    <li className="plugin-flow-row plugin-flow-row-top">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Icon
          className={cn(
            'mt-0.5 size-3.5 shrink-0',
            sensitive ? 'text-status-amber' : 'text-muted-foreground',
          )}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-sm font-medium text-foreground">{labels.title(entry)}</span>
            {!isReviewed(entry) ? (
              <span className="text-xs text-status-blue">{t('consent.badges.new')}</span>
            ) : null}
            {control !== undefined && entry.kind === 'hook' ? (
              <span className="plugin-text-subtle text-xs">· {t('consent.badges.hook')}</span>
            ) : null}
          </div>
          {description ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          ) : null}
          <p className="plugin-text-subtle mt-0.5 font-mono text-xs break-all">
            {labels.detail(entry)}
          </p>
        </div>
      </div>
      {control !== undefined ? (
        <div className="shrink-0">{control}</div>
      ) : trailingLabel ? (
        <span
          className={cn('shrink-0 text-xs', sensitive ? 'text-status-amber' : 'plugin-text-subtle')}
        >
          {trailingLabel}
        </span>
      ) : null}
    </li>
  );
}

/**
 * Calm Scheme A permission rows for `PluginConsentDialog`: flattens requested permissions into one
 * hairline `.plugin-flow-group` ordered highest risk first, keeping trailing labels strictly for
 * decision-relevant risk/consent signals (`Sensitive`, `Asked once`, `Hook`) or an inline control.
 */
export function PermissionGroups({
  groups,
  labels,
  control,
}: {
  groups: readonly PluginPermissionGroup[];
  labels: PermissionLabels;
  control?: (entry: PluginPermissionEntry) => ReactNode;
}) {
  const rows = groups.flatMap((group) =>
    group.entries.map((entry) => ({ tier: group.tier, entry })),
  );
  if (!rows.length) return null;
  return (
    <ul className="plugin-flow-group m-0 list-none p-0">
      {rows.map(({ tier, entry }) => (
        <PermissionRow
          key={`${tier}:${permissionKey(entry)}`}
          tier={tier}
          entry={entry}
          labels={labels}
          control={control?.(entry)}
        />
      ))}
    </ul>
  );
}
