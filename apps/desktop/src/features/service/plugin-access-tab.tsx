import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  needsConsent,
  type CapabilityTier,
  type PluginDevelopment,
  type PluginPermissionEntry,
  type PluginPermissionGroup,
  type PluginPermissionsOverview,
  type PluginSummary,
} from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Label } from '@atd/ui/components/label';
import { Switch } from '@atd/ui/components/switch';
import { cn } from '@atd/ui/lib/utils';
import { ExtensionLoadError } from './extension-detail-fields';
import { PluginAccessRuntimeRows } from './plugin-access-runtime-rows';
import { confirmPluginAllow } from './plugin-consent-store';
import './plugin-page-flow.css';
import { usePermissionLabels, type PermissionLabels } from './plugin-permission-labels';
import { usePluginConsentMutations, usePluginPermissions } from './use-plugin-consents';
import { usePluginRuntimeMutations } from './use-plugin-runtime';

function permissionKey(entry: PluginPermissionEntry): string {
  if (entry.kind === 'module') return `module:${entry.module}`;
  return entry.kind === 'hook' ? `hook:${entry.event}:${entry.mode}` : 'resident';
}

function isReviewed(entry: PluginPermissionEntry): boolean {
  if (entry.kind === 'module') return entry.ops.every((op) => op.reviewed);
  return entry.kind === 'hook' ? entry.reviewed : true;
}

function tierList(
  groups: readonly PluginPermissionGroup[],
  tier: CapabilityTier,
  labels: PermissionLabels,
  language: string,
): string {
  return new Intl.ListFormat(language, { type: 'conjunction' }).format(
    groups
      .filter((group) => group.tier === tier)
      .flatMap((group) => group.entries.map((entry) => labels.title(entry))),
  );
}

function ConsentRowSwitch({
  overview,
  entry,
  label,
  disabled,
}: {
  overview: PluginPermissionsOverview;
  entry: PluginPermissionEntry;
  label: string;
  disabled: boolean;
}) {
  const { t } = useTranslation('plugins');
  const mutations = usePluginConsentMutations();
  const [busy, setBusy] = useState(false);
  if (entry.kind !== 'module' || !needsConsent(entry.tier)) return null;
  const { module } = entry;
  const checked = entry.consent === 'granted' || entry.consent === 'partial';
  const change = async (next: boolean) => {
    setBusy(true);
    try {
      await (next
        ? confirmPluginAllow(overview, { module })
        : mutations.revoke({ id: overview.pluginId, module }));
    } catch {
      // Toast reports errors; switch keeps service state.
    } finally {
      setBusy(false);
    }
  };
  return (
    <Switch
      aria-label={t('consent.section.switch', { name: label })}
      aria-busy={busy || undefined}
      checked={checked}
      disabled={disabled || busy}
      onCheckedChange={(next) => void change(next)}
    />
  );
}

function DevelopmentRows({
  plugin,
  development,
  connected,
  locked,
}: {
  plugin: PluginSummary;
  development: PluginDevelopment;
  connected: boolean;
  locked: boolean;
}) {
  const { t } = useTranslation('settings');
  const followId = useId();
  const mutations = usePluginRuntimeMutations(plugin.id);
  const reinstalling = development.state === 'reinstalling' || mutations.reinstallPending;
  const source = plugin.revision
    ? t('extensions.plugins.development.sourceRevision', {
        path: development.sourcePath,
        revision: plugin.revision,
      })
    : development.sourcePath;
  return (
    <>
      <div className="plugin-flow-row">
        <div className="min-w-0 flex-1">
          <Label htmlFor={followId} className="text-sm font-medium text-foreground">
            {t('extensions.plugins.development.follow')}
          </Label>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t('extensions.plugins.development.followDescription', {
              path: development.sourcePath,
            })}
          </p>
        </div>
        <Switch
          id={followId}
          checked={development.follow}
          disabled={!connected || mutations.followPending}
          aria-busy={mutations.followPending || undefined}
          onCheckedChange={(next) => void mutations.setFollow(next).catch(() => undefined)}
        />
      </div>
      <div className="plugin-flow-row">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">
            {t('extensions.plugins.development.source')}
          </div>
          <p className="mt-0.5 font-mono text-xs break-all text-muted-foreground">{source}</p>
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!connected || locked || reinstalling}
          aria-busy={reinstalling || undefined}
          onClick={mutations.reinstall}
        >
          {t(
            reinstalling
              ? 'extensions.plugins.development.reinstalling'
              : 'extensions.plugins.development.reinstall',
          )}
        </Button>
      </div>
    </>
  );
}

/**
 * Scheme A flattened Runtime & permissions tab: consolidates sandboxed/trusted runtime controls,
 * background residency, local-development watch/reinstall, and capability permission switches into
 * one calm `.plugin-flow-group` without nested section cards, headings, or 32x32 icon tiles.
 */
export function PluginAccessTab({
  plugin,
  development,
  name,
  connected,
  locked,
  hasPermissions,
}: {
  plugin: PluginSummary;
  development?: PluginDevelopment | undefined;
  name: string;
  connected: boolean;
  locked: boolean;
  hasPermissions: boolean;
}) {
  const { t: tPlugins, i18n } = useTranslation('plugins');
  const labels = usePermissionLabels();
  const installed = plugin.origin === 'installed';
  const permissions = usePluginPermissions(plugin.id, connected && installed);
  const { overview } = permissions;

  const groups = (overview?.groups ?? [])
    .map((group) => ({
      ...group,
      entries: group.entries.filter((entry) => entry.kind !== 'resident'),
    }))
    .filter((group) => group.entries.length > 0);
  const consentGroups = groups.filter((group) => needsConsent(group.tier));
  const consentRows = consentGroups.flatMap((group) =>
    group.entries.map((entry) => ({ tier: group.tier, entry })),
  );
  const hasHooks = consentRows.some(({ entry }) => entry.kind === 'hook');
  const gestures = tierList(groups, 'gesture', labels, i18n.language);
  const open = tierList(groups, 'open', labels, i18n.language);
  const passiveNote = [
    gestures ? tPlugins('consent.note.gesturesOnly', { list: gestures }) : '',
    open ? tPlugins('consent.note.openOnly', { list: open }) : '',
  ]
    .filter(Boolean)
    .join(' ');
  const showPermLoadError = hasPermissions && permissions.failed && !overview;
  const hasGroupRows =
    Boolean(plugin.runtime) || Boolean(development) || showPermLoadError || consentRows.length > 0;

  return (
    <div className="flex flex-col gap-2.5">
      {hasGroupRows ? (
        <div className="plugin-flow-group">
          {plugin.runtime ? (
            <PluginAccessRuntimeRows
              plugin={plugin}
              name={name}
              connected={connected}
              locked={locked}
              overview={overview}
            />
          ) : null}
          {development ? (
            <DevelopmentRows
              plugin={plugin}
              development={development}
              connected={connected}
              locked={locked}
            />
          ) : null}
          {showPermLoadError ? (
            <div className="plugin-flow-row-stack">
              <ExtensionLoadError
                message={tPlugins('consent.section.loadFailed')}
                onRetry={permissions.retry}
              />
            </div>
          ) : null}
          {overview
            ? consentRows.map(({ tier, entry }) => {
                const title = labels.title(entry);
                const description = labels.description(entry);
                const detail = labels.detail(entry);
                return (
                  <div key={permissionKey(entry)} className="plugin-flow-row">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-sm font-medium text-foreground">{title}</span>
                        <span
                          className={cn(
                            'text-xs',
                            tier === 'sensitive' ? 'text-status-amber' : 'plugin-text-subtle',
                          )}
                        >
                          {tPlugins(`consent.badges.${tier}`)}
                        </span>
                        {entry.kind === 'hook' ? (
                          <span className="plugin-text-subtle text-xs">
                            · {tPlugins('consent.badges.hook')}
                          </span>
                        ) : null}
                        {isReviewed(entry) ? null : (
                          <span className="text-xs text-status-blue">
                            · {tPlugins('consent.badges.new')}
                          </span>
                        )}
                      </div>
                      {description ? (
                        <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
                      ) : null}
                      {detail ? (
                        <p className="plugin-text-subtle mt-0.5 font-mono text-xs break-all">
                          {detail}
                        </p>
                      ) : null}
                    </div>
                    <ConsentRowSwitch
                      overview={overview}
                      entry={entry}
                      label={title}
                      disabled={!connected}
                    />
                  </div>
                );
              })
            : null}
        </div>
      ) : null}
      {overview && hasPermissions && consentRows.length === 0 ? (
        <p className="text-xs text-muted-foreground">{tPlugins('consent.section.none')}</p>
      ) : null}
      {hasHooks ? (
        <p className="text-xs text-muted-foreground">{tPlugins('consent.section.hooks')}</p>
      ) : null}
      {passiveNote ? <p className="text-xs text-muted-foreground">{passiveNote}</p> : null}
      {overview?.unsupported.length ? (
        <p className="text-xs text-muted-foreground">
          {tPlugins('consent.unsupported', { list: overview.unsupported.join(', ') })}
        </p>
      ) : null}
    </div>
  );
}
