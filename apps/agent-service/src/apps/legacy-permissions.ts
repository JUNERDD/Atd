import { createHash } from 'node:crypto';
import {
  APP_CAPABILITIES,
  APP_CAPABILITY_MODULES,
  needsConsent,
  type AppCapabilityConsent,
  type Capability,
  type CapabilityModuleId,
  type CapabilityPendingRequest,
} from '@atd/agent-contracts';
import type { CapabilityConsents, PluginPermissionView } from '../capabilities/index.js';
import type { Logger } from '../logging.js';
import { moduleConsent } from '../plugins/consent-overview.js';
import { appCapabilityDeclarations } from './plugin/manifest.js';
import type { AppRecord } from './records.js';
import type { AppStore } from './store.js';

/**
 * Authorization of the user apps that have not moved into plugins (plan T7.8: an app whose
 * migration failed or is held stays usable as it was). Their backends call the capability broker
 * under their app id, as a migrated app's backend does, so one broker, one consent ledger and the
 * same module implementations serve every app, and the modules keep the apps' own policies for
 * any app id (no guarded MCP tool, `not_implemented` for `memory.write`). What stays an
 * unmigrated app's own is the view below and where it asks: in the task panel, as before plugins
 * (plugins/consent-routes.ts `canAsk`).
 */

/** Its backend runs online as it always did, so it reaches no host through the broker. */
const NO_NETWORK = { hosts: [] };

/** Each module an app category stands for, back to the category. */
const CAPABILITY_OF = new Map<CapabilityModuleId, Capability>(
  APP_CAPABILITIES.map((capability) => [APP_CAPABILITY_MODULES[capability], capability]),
);

/**
 * The app as authorization sees it (plugins/permissions.ts `provideAppPermissions`): always on,
 * declaring what its plugin will once it migrates (`appCapabilityDeclarations` of its record's
 * categories and purposes), and reviewed as declared, as the apps' own broker allowed every
 * category the manifest lists. The hash is of those declarations, so a build that changes them
 * replaces a request still waiting on the old ones.
 */
export function legacyPermissionView(app: AppRecord): PluginPermissionView {
  const capabilities = appCapabilityDeclarations(app, NO_NETWORK);
  const permissionsHash = createHash('sha256')
    .update('atd-app-permissions/1\n')
    .update(JSON.stringify(capabilities))
    .digest('hex');
  return {
    name: app.name,
    enabled: true,
    permissionsHash,
    capabilities,
    reviewedCapabilities: capabilities,
  };
}

/**
 * The app's waiting requests as the task panel shows and answers them (`AppSummary.consents`,
 * answered by `PATCH /v1/apps/:appId/grants`): one per category, oldest first, as `pending`
 * lists them. An app raises no request for a subject inside a module, so none is shown.
 */
export function legacyConsents(
  app: AppRecord,
  pending: readonly CapabilityPendingRequest[],
): AppCapabilityConsent[] {
  return pending.flatMap((request) => {
    const capability = CAPABILITY_OF.get(request.module);
    if (!capability || request.subject) return [];
    const purpose = app.purposes?.[capability];
    return [
      {
        id: request.id,
        kind: 'app.capability',
        appId: app.id,
        appName: app.name,
        capability,
        ...(purpose ? { purpose } : {}),
        createdAt: request.createdAt,
      },
    ];
  });
}

/**
 * Moves the answers every unmigrated app's record kept into module consents, then stores the
 * record without them, so each app's answers move once (`handOverGrants`). The record's
 * `updatedAt` stays, since the app itself did not change. An app whose move fails keeps its
 * answers in its record for the next start, and is warned about.
 */
export async function handOverAllGrants(
  store: AppStore,
  consents: Pick<CapabilityConsents, 'find' | 'decide'>,
  log: Logger,
): Promise<void> {
  for (const app of store.list()) {
    if (!Object.keys(app.grants).length) continue;
    try {
      await handOverGrants(consents, app);
      await store.change(app.id, (draft) => ({ ...(draft ?? app), grants: {} }));
    } catch (error) {
      log.warn('The answers of an app were not moved into its consents.', {
        appId: app.id,
        error: String(error),
      });
    }
  }
}

/**
 * Moves the answers an unmigrated app's record kept (`grants`, the apps' own ledger before T7.8)
 * into module consents, where every app's answers live since: each answered category becomes its
 * module's consent with the scope a prompt would record, unless that module was decided since
 * (a move a stop interrupted). Its migration finds the consents in place and leaves them
 * (migrate-apps-steps.ts).
 */
async function handOverGrants(
  consents: Pick<CapabilityConsents, 'find' | 'decide'>,
  app: AppRecord,
): Promise<void> {
  const view = legacyPermissionView(app);
  for (const capability of APP_CAPABILITIES) {
    const decision = app.grants[capability];
    const module = APP_CAPABILITY_MODULES[capability];
    if (!decision || consents.find({ pluginId: app.id, module })) continue;
    const now = moduleConsent(view, module);
    if (!now || !needsConsent(now.tier)) continue;
    await consents.decide({
      pluginId: app.id,
      module,
      decision,
      tier: now.tier,
      permissionsHash: view.permissionsHash,
      scope: now.scope,
    });
  }
}
