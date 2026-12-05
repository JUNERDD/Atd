import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  needsConsent,
  type CapabilityTier,
  type PluginPermissionEntry,
  type PluginPermissionGroup,
  type PluginPermissionsOverview,
} from '@atd/agent-contracts';
import { Switch } from '@atd/ui/components/switch';
import { ExtensionDetailSection, ExtensionLoadError } from './extension-detail-fields';
import { confirmPluginAllow } from './plugin-consent-store';
import { usePermissionLabels, type PermissionLabels } from './plugin-permission-labels';
import { PermissionGroups } from './plugin-permission-rows';
import { usePluginConsentMutations, usePluginPermissions } from './use-plugin-consents';

/** The titles of a tier's rows as one list in the UI language, empty when it has none. */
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

/**
 * A module consent row's switch: off revokes the consent; on asks again through the dialog. The
 * resident grant has its own row in the runtime block (`PluginRuntimeBlock`).
 */
function ConsentSwitch({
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
  const id = overview.pluginId;
  async function change(next: boolean) {
    setBusy(true);
    try {
      await (next ? confirmPluginAllow(overview, { module }) : mutations.revoke({ id, module }));
    } catch {
      // The write's toast reports it; the switch keeps the state the service has.
    } finally {
      setBusy(false);
    }
  }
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

/**
 * An installed plugin's Permissions section (App / Plugin page · Permissions): its sensitive and
 * grant permissions with a switch each. Turning one off revokes it, and the features that need it
 * stop working; turning it on asks through the consent dialog again. Hooks follow the plugin's own
 * switch. Notes name what happens only when the user acts and what needs no permission. Keeping
 * it running in the background is the runtime block's, so a plugin that asks for nothing else
 * shows no section.
 */
export function PluginPermissionsSection({
  pluginId,
  connected,
}: {
  pluginId: string;
  connected: boolean;
}) {
  const { t, i18n } = useTranslation('plugins');
  const labels = usePermissionLabels();
  const { overview, failed, retry } = usePluginPermissions(pluginId, connected);
  if (failed && !overview)
    return (
      <ExtensionDetailSection label={t('consent.section.title')}>
        <ExtensionLoadError message={t('consent.section.loadFailed')} onRetry={retry} />
      </ExtensionDetailSection>
    );
  const groups = (overview?.groups ?? [])
    .map((group) => ({
      ...group,
      entries: group.entries.filter((entry) => entry.kind !== 'resident'),
    }))
    .filter((group) => group.entries.length > 0);
  if (!overview || !groups.length) return null;
  const consentGroups = groups.filter((group) => needsConsent(group.tier));
  const hasHooks = consentGroups.some((group) => group.entries.some((e) => e.kind === 'hook'));
  const gestures = tierList(groups, 'gesture', labels, i18n.language);
  const open = tierList(groups, 'open', labels, i18n.language);
  return (
    <ExtensionDetailSection label={t('consent.section.title')}>
      <p className="settings-field-note">{t('consent.section.description')}</p>
      {consentGroups.length ? (
        <PermissionGroups
          groups={consentGroups}
          labels={labels}
          control={(entry) => (
            <ConsentSwitch
              overview={overview}
              entry={entry}
              label={labels.title(entry)}
              disabled={!connected}
            />
          )}
        />
      ) : (
        <p className="settings-field-note">{t('consent.section.none')}</p>
      )}
      {hasHooks ? <p className="settings-field-note">{t('consent.section.hooks')}</p> : null}
      {gestures || open ? (
        <p className="settings-field-note">
          {[
            gestures ? t('consent.note.gesturesOnly', { list: gestures }) : '',
            open ? t('consent.note.openOnly', { list: open }) : '',
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      ) : null}
      {overview.unsupported.length ? (
        <p className="settings-field-note">
          {t('consent.unsupported', { list: overview.unsupported.join(', ') })}
        </p>
      ) : null}
    </ExtensionDetailSection>
  );
}
