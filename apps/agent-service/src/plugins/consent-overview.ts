import {
  needsConsent,
  pluginPermissionGroups,
  strongestTier,
  type CapabilityConsent,
  type CapabilityConsentScope,
  type CapabilityModuleId,
  type CapabilityTier,
  type PluginConsentState,
  type PluginPermissionEntry,
  type PluginPermissionsOverview,
} from '@atd/agent-contracts';
import { pluginPermissions, type InstalledPlugin, type ResolvedPlugin } from '@atd/plugin-kit';
import { moduleConsentScope } from '../capabilities/authorize.js';
import type { CapabilityConsents, PluginPermissionView } from '../capabilities/index.js';
import { permissionChanges } from './consent-changes.js';
import { localizedRequest, pluginText } from './consent-text.js';

/** What a module consent covers now, and the tier it is recorded with. */
export interface ModuleConsent {
  scope: CapabilityConsentScope;
  tier: CapabilityTier;
}

/**
 * The scope a consent for `module` covers today: every op of the module the plugin declares in
 * both its current and reviewed permissions and the registry knows, with the declared hosts the
 * review covered: authorization's `moduleConsentScope`, the scope its own prompt records, so a
 * consent given here and one given at a call compare alike. Null when
 * nothing of the module can be consented to (nothing declared, reviewed and known).
 */
export function moduleConsent(
  view: PluginPermissionView,
  module: CapabilityModuleId,
): ModuleConsent | null {
  const { covered, tiers, scope } = moduleConsentScope(view, module);
  return covered.length ? { tier: strongestTier(tiers), scope } : null;
}

/** How a stored module consent stands against what the module may be consented to now. */
export function consentState(
  record: CapabilityConsent | undefined,
  now: ModuleConsent | null,
): PluginConsentState {
  if (!record) return 'none';
  if (record.decision === 'denied') return 'denied';
  if (!now) return 'granted';
  const hosts = record.scope.hosts ?? [];
  const covers =
    now.scope.ops.every((op) => record.scope.ops.includes(op)) &&
    (now.scope.hosts ?? []).every((host) => hosts.includes(host));
  return covers ? 'granted' : 'partial';
}

export interface OverviewInput {
  installed: InstalledPlugin;
  plugin: ResolvedPlugin;
  view: PluginPermissionView;
  consents: CapabilityConsents;
  language: string;
}

/**
 * An installed plugin's permissions by tier with the user's answers: each consent module's state
 * and subject answers, the resident grant, what turning it on must ask, its waiting requests and,
 * while it waits for re-review, what the update changed. Purposes are localized for `language`.
 */
export function pluginPermissionsOverview(input: OverviewInput): PluginPermissionsOverview {
  const { installed, plugin, view, consents, language } = input;
  const text = (value: string) => pluginText(installed, value, language);
  const declared = pluginPermissions(installed.plugin);
  const { groups, unsupported } = pluginPermissionGroups({
    capabilities: declared.capabilities.map((item) => ({ ...item, purpose: text(item.purpose) })),
    hooks: declared.hooks,
    resident: plugin.resident,
    reviewed: {
      capabilities: view.reviewedCapabilities,
      hooks: plugin.review?.allowed.hooks ?? [],
    },
  });
  const stored = consents.consents(installed.id);
  const ask: PluginPermissionsOverview['ask'] = { modules: [], resident: false, hooks: false };
  const withConsent = (entry: PluginPermissionEntry): PluginPermissionEntry => {
    if (entry.kind === 'resident') {
      ask.resident ||= !entry.granted;
      return entry;
    }
    if (entry.kind === 'hook') {
      ask.hooks ||= entry.reviewed;
      return entry;
    }
    if (!needsConsent(entry.tier)) return entry;
    const now = moduleConsent(view, entry.module);
    const record = stored.find((item) => item.module === entry.module && !item.subject);
    const consent = consentState(record, now);
    if (now && consent !== 'granted') ask.modules.push(entry.module);
    const subjects = stored.flatMap((item) =>
      item.module === entry.module && item.subject
        ? [{ subject: item.subject, decision: item.decision }]
        : [],
    );
    return { ...entry, consent, subjects };
  };
  return {
    pluginId: installed.id,
    pluginName: view.name.slice(0, 256) || installed.id,
    enabled: plugin.enabled,
    permissionsHash: view.permissionsHash,
    groups: groups.map((group) => ({ ...group, entries: group.entries.map(withConsent) })),
    unsupported,
    ask,
    pending: consents.pending(installed.id).map((request) => localizedRequest(text, request)),
    changes:
      plugin.review?.state === 'needs-review'
        ? permissionChanges(plugin.review.diff, declared.capabilities, text)
        : [],
  };
}
