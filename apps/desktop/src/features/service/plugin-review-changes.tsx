import { useId } from 'react';
import { Minus, Pencil, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  capabilityModuleOf,
  isCapabilityModuleId,
  type CapabilityTier,
  type PluginPermissionChange,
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
import { TIER_ICONS, usePermissionLabels } from './plugin-permission-labels';

const SECTIONS = ['permissions', 'hooks', 'code', 'kinds'] as const;
const MARKERS = { added: Plus, removed: Minus, changed: Pencil } as const;
const TIER_TONES = { sensitive: 'amber', grant: 'blue', gesture: 'gray', open: 'gray' } as const;

/** A change's tier as a status badge: what the new or changed permission asks of the user. */
function TierBadge({ tier }: { tier: CapabilityTier }) {
  const { t } = useTranslation('plugins');
  const Icon = TIER_ICONS[tier];
  return (
    <Badge variant="status" tone={TIER_TONES[tier]}>
      <Icon data-icon="inline-start" aria-hidden="true" />
      {t(`consent.badges.${tier}`)}
    </Badge>
  );
}

/** The code a change adds or drops, named by what runs it (`runtime:`, `tool:`, …). */
function codeKind(id: string) {
  const prefix = id.slice(0, id.indexOf(':'));
  return prefix === 'runtime' || prefix === 'tool' || prefix === 'command' || prefix === 'trigger'
    ? prefix
    : 'other';
}

function useChangeText() {
  const { t } = useTranslation('plugins');
  const labels = usePermissionLabels();
  return (change: PluginPermissionChange) => {
    if (change.section === 'hooks' && change.hook) {
      const { event, mode, scopes } = change.hook;
      // As a row reads it; the tier badge comes from the change itself.
      const hook = {
        kind: 'hook' as const,
        event,
        mode,
        ...(scopes ? { scopes } : {}),
        tier: 'grant' as const,
        reviewed: true,
      };
      return {
        title: labels.hook(change.id),
        description: labels.description(hook),
        detail: labels.detail(hook),
      };
    }
    if (change.section === 'permissions') {
      const moduleId = capabilityModuleOf(change.id);
      const from = change.from ?? [];
      const to = change.to ?? [];
      const hosts =
        change.change === 'changed'
          ? `${labels.hosts(from)} → ${[
              ...to.filter((host) => !from.includes(host)).map((host) => `+ ${host}`),
              ...from.filter((host) => !to.includes(host)).map((host) => `− ${host}`),
            ].join(', ')}`
          : to.length
            ? labels.hosts(to)
            : '';
      return {
        title: isCapabilityModuleId(moduleId) ? labels.module(moduleId) : change.id,
        description: change.purpose ?? '',
        detail: hosts ? `${change.id} · ${hosts}` : change.id,
      };
    }
    if (change.section === 'code') {
      return {
        title: t(`consent.review.code.${codeKind(change.id)}`),
        description: '',
        detail: change.id,
      };
    }
    return { title: t('consent.review.kind'), description: '', detail: change.kind ?? change.id };
  };
}

function ChangeRow({ change }: { change: PluginPermissionChange }) {
  const { t } = useTranslation('plugins');
  const text = useChangeText()(change);
  const Marker = MARKERS[change.change];
  return (
    <Item size="sm" className="settings-card-row items-start" asChild>
      <li>
        <ItemMedia variant="icon">
          <Marker
            aria-hidden="true"
            className={
              change.change === 'added'
                ? 'text-status-green'
                : change.change === 'removed'
                  ? 'text-status-red'
                  : 'text-status-amber'
            }
          />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="whitespace-normal">
            <span className="sr-only">{t(`consent.review.markers.${change.change}`)}: </span>
            {text.title}
          </ItemTitle>
          {text.description ? (
            <ItemDescription className="whitespace-normal">{text.description}</ItemDescription>
          ) : null}
          <p className="font-mono text-xs break-all text-muted-foreground">{text.detail}</p>
        </ItemContent>
        {change.tier ? (
          <ItemActions>
            <TierBadge tier={change.tier} />
          </ItemActions>
        ) : null}
      </li>
    </Item>
  );
}

function ChangeSection({
  section,
  changes,
}: {
  section: (typeof SECTIONS)[number];
  changes: PluginPermissionChange[];
}) {
  const { t } = useTranslation('plugins');
  const id = useId();
  return (
    <section className="flex flex-col gap-2" aria-labelledby={id}>
      <h4 id={id} className="flex items-center gap-2 text-xs font-medium">
        {t(`consent.review.sections.${section}`)}
        <span className="font-normal text-muted-foreground">{changes.length}</span>
      </h4>
      <Card size="sm" className="settings-card">
        <ItemGroup>
          {changes.map((change) => (
            <ChangeRow key={`${change.change}\n${change.id}`} change={change} />
          ))}
        </ItemGroup>
      </Card>
    </section>
  );
}

/**
 * "Changes since you approved" (App / Review diff row): what an update adds to, changes in or
 * drops from the permissions, hooks, code and kinds of content the user last reviewed.
 */
export function PluginReviewChangeList({ changes }: { changes: PluginPermissionChange[] }) {
  const { t } = useTranslation('plugins');
  if (!changes.length) return null;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs font-medium">{t('consent.review.title')}</p>
      {SECTIONS.map((section) => {
        const inSection = changes.filter((change) => change.section === section);
        return inSection.length ? (
          <ChangeSection key={section} section={section} changes={inSection} />
        ) : null;
      })}
    </div>
  );
}
