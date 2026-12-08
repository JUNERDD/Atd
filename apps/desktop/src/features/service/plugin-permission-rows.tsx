import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  CapabilityTier,
  PluginPermissionEntry,
  PluginPermissionGroup,
} from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { Card } from '@atd/ui/components/card';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@atd/ui/components/item';
import {
  ENTRY_ICONS,
  MODULE_ICONS,
  TIER_ICONS,
  type PermissionLabels,
} from './plugin-permission-labels';
import './plugin-preview.css';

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

/**
 * One permission (App / Permission row): its icon, name, the plugin's purpose and the exact
 * declaration in monospace, with a Hook badge, a New badge for what the user has not reviewed,
 * and an optional trailing control (the plugin page's revoke switch).
 */
function PermissionRow({
  entry,
  labels,
  control,
}: {
  entry: PluginPermissionEntry;
  labels: PermissionLabels;
  control?: ReactNode;
}) {
  const { t } = useTranslation('plugins');
  const Icon = entry.kind === 'module' ? MODULE_ICONS[entry.module] : ENTRY_ICONS[entry.kind];
  const description = labels.description(entry);
  return (
    <Item size="sm" className="settings-card-row items-start" asChild>
      <li>
        <ItemMedia variant="icon">
          <Icon aria-hidden="true" />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="whitespace-normal">{labels.title(entry)}</ItemTitle>
          {description ? (
            <ItemDescription className="whitespace-normal">{description}</ItemDescription>
          ) : null}
          <p className="font-mono text-xs break-all text-muted-foreground">
            {labels.detail(entry)}
          </p>
        </ItemContent>
        <ItemActions>
          {isReviewed(entry) ? null : (
            <Badge variant="status" tone="blue">
              {t('consent.badges.new')}
            </Badge>
          )}
          {entry.kind === 'hook' ? (
            <Badge variant="outline">{t('consent.badges.hook')}</Badge>
          ) : null}
          {control}
        </ItemActions>
      </li>
    </Item>
  );
}

/** A tier's title with its icon and row count, and what the tier means (App / Permission group). */
function PermissionTierHeader({
  id,
  tier,
  count,
  labels,
}: {
  id: string;
  tier: CapabilityTier;
  count: number;
  labels: PermissionLabels;
}) {
  const Icon = TIER_ICONS[tier];
  return (
    <div className="flex flex-col gap-0.5">
      <h4 id={id} className="flex items-center gap-2 text-xs font-medium">
        <Icon
          aria-hidden="true"
          className={tier === 'sensitive' ? 'size-3.5 text-status-amber' : 'size-3.5'}
        />
        {labels.tier(tier)}
        <span className="font-normal text-muted-foreground">{count}</span>
      </h4>
      <p className="text-xs text-pretty text-muted-foreground">{labels.tierDescription(tier)}</p>
    </div>
  );
}

function TierGroup({
  group,
  labels,
  control,
}: {
  group: PluginPermissionGroup;
  labels: PermissionLabels;
  control?: ((entry: PluginPermissionEntry) => ReactNode) | undefined;
}) {
  const id = useId();
  return (
    <section className="flex flex-col gap-2" aria-labelledby={id}>
      <PermissionTierHeader
        id={id}
        tier={group.tier}
        count={group.entries.length}
        labels={labels}
      />
      <Card size="sm" className="settings-card">
        <ItemGroup>
          {group.entries.map((entry) => (
            <PermissionRow
              key={permissionKey(entry)}
              entry={entry}
              labels={labels}
              control={control?.(entry)}
            />
          ))}
        </ItemGroup>
      </Card>
    </section>
  );
}

/**
 * Permissions grouped by tier, what needs the most care first. `control` adds a row's trailing
 * control; the groups shown are the caller's (the dialog shows only what it asks for).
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
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <TierGroup key={group.tier} group={group} labels={labels} control={control} />
      ))}
    </div>
  );
}
