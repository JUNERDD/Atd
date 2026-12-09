import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  PluginPermissionEntry,
  PluginResidentPermission,
  PluginSummary,
} from '@atd/agent-contracts';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import { ItemsPlaceholder, LoadingPlaceholder } from '../../components/loading-placeholder';
import { messageOf } from '../../lib/errors';
import { SettingsSwitchRow } from '../settings/settings-switch-row';
import { ExtensionDetailSection, ExtensionLoadError } from './extension-detail-fields';
import { confirmPluginAllow } from './plugin-consent-store';
import { PluginRuntimeStatusRow } from './plugin-runtime-status';
import { usePluginConsentMutations, usePluginPermissions } from './use-plugin-consents';
import {
  requestPluginTrust,
  usePluginRuntime,
  usePluginRuntimeMutations,
} from './use-plugin-runtime';

const isResident = (entry: PluginPermissionEntry): entry is PluginResidentPermission =>
  entry.kind === 'resident';

/**
 * "Keep running in the background" (C12): the resident grant, which the plugin page shows here
 * and not among its permissions. On asks through the consent dialog; off withdraws the grant.
 */
function ResidentRow({ pluginId, disabled }: { pluginId: string; disabled: boolean }) {
  const { t } = useTranslation('settings');
  const id = useId();
  const { overview } = usePluginPermissions(pluginId, !disabled);
  const consent = usePluginConsentMutations();
  const [busy, setBusy] = useState(false);
  const entry = overview?.groups.flatMap((group) => group.entries).find(isResident);
  if (!overview || !entry) return null;
  const change = async (next: boolean) => {
    setBusy(true);
    try {
      await (next
        ? confirmPluginAllow(overview, { resident: true })
        : consent.setResident({ id: pluginId, granted: false }));
    } catch {
      // The write's toast reports it; the switch keeps the state the service has.
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsSwitchRow
      id={id}
      title={t('extensions.plugins.runtime.resident.title')}
      description={t('extensions.plugins.runtime.resident.description')}
      checked={entry.granted}
      pending={busy}
      disabled={disabled}
      onCheckedChange={(next) => void change(next)}
    />
  );
}

/**
 * An installed plugin's Runtime section (App / Plugin runtime block · Rhea), for plugins that
 * declare a runtime: its state with what the user can do about it, keeping it running in the
 * background when it asks to, and trusting it to run outside the sandbox when its source allows
 * (a local folder or the agent). Trusting goes through the shell's native dialog, which the page
 * cannot stand in for; turning trust off runs it sandboxed again.
 */
export function PluginRuntimeBlock({
  plugin,
  name,
  connected,
  locked,
}: {
  plugin: PluginSummary;
  name: string;
  connected: boolean;
  /** A write to the plugin is in flight. */
  locked: boolean;
}) {
  const { t } = useTranslation('settings');
  const trustId = useId();
  const { status, failed, retry } = usePluginRuntime(plugin.id, connected);
  const mutations = usePluginRuntimeMutations(plugin.id);
  const [trusting, setTrusting] = useState(false);
  const [trustNote, setTrustNote] = useState<string | null>(null);
  const label = t('extensions.plugins.runtime.title');

  if (!status) {
    if (!connected) return null;
    return (
      <ExtensionDetailSection label={label}>
        {failed ? (
          <ExtensionLoadError
            message={t('extensions.plugins.runtime.loadFailed')}
            onRetry={retry}
          />
        ) : (
          <LoadingPlaceholder label={t('extensions.detailLoading')}>
            <Card size="sm" className="settings-card">
              <ItemsPlaceholder size="sm" count={2} media="none" trailing="switch" inCard />
            </Card>
          </LoadingPlaceholder>
        )}
      </ExtensionDetailSection>
    );
  }

  async function trust() {
    setTrusting(true);
    setTrustNote(null);
    try {
      setTrustNote(await requestPluginTrust(plugin.id, name, t));
    } catch (error) {
      setTrustNote(messageOf(error));
    } finally {
      setTrusting(false);
    }
  }
  async function setTrusted(next: boolean) {
    if (next) return trust();
    setTrustNote(null);
    try {
      await mutations.withdrawTrust();
    } catch {
      // The write's toast reports it; the switch keeps the state the service has.
    }
  }

  const changed = status.trust === 'changed';
  return (
    <ExtensionDetailSection label={label}>
      <Card size="sm" className="settings-card">
        <ItemGroup>
          <PluginRuntimeStatusRow
            status={status}
            name={name}
            enabled={plugin.enabled}
            locked={!connected || locked}
            pending={mutations.pending}
            trusting={trusting}
            onAction={mutations.run}
            onTrust={() => void trust()}
          />
          <ResidentRow pluginId={plugin.id} disabled={!connected} />
          {status.trust === 'notEligible' ? null : (
            <SettingsSwitchRow
              id={trustId}
              title={t('extensions.plugins.runtime.trust.title')}
              description={t(
                changed
                  ? 'extensions.plugins.runtime.trust.changedDescription'
                  : 'extensions.plugins.runtime.trust.description',
              )}
              checked={status.trust === 'trusted' || changed}
              pending={trusting || mutations.withdrawPending}
              disabled={!connected}
              note={trustNote ?? undefined}
              onCheckedChange={(next) => void setTrusted(next)}
            />
          )}
        </ItemGroup>
      </Card>
    </ExtensionDetailSection>
  );
}
