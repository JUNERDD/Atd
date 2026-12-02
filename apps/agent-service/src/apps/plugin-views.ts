import { realpath } from 'node:fs/promises';
import {
  APP_CAPABILITIES,
  APP_CAPABILITY_MODULES,
  needsConsent,
  type AppDetail,
  type AppGrants,
  type AppManifest,
  type AppRuntime,
  type AppRuntimeWindow,
  type AppSummary,
  type AppSurface,
  type CapabilityModuleId,
  type GrantState,
  type PatchAppGrantsRequest,
} from '@atd/agent-contracts';
import type { CapabilityConsents, PluginPermissionSource } from '../capabilities/index.js';
import { moduleConsent, type ModuleConsent } from '../plugins/consent-overview.js';
import { PluginDataStores } from '../plugins/surfaces/data-stores.js';
import { AppFailure } from './errors.js';
import { appWindowOf, readAppPluginManifest } from './plugin/manifest.js';
import type { AppOverlay } from './plugin/overlay-records.js';
import type { AppRevisionFiles } from './plugin/revision.js';
import { readAppManifest } from './plugin-versions.js';

/**
 * The `/v1/apps` view of a migrated app (C38 §8): the same DTOs as a legacy app's, read from its
 * overlay, its current revision's files and its plugin's module consents.
 */

/** What a revision's own files say about the app, which neither the overlay nor the DTOs keep. */
export interface RevisionInfo {
  manifest: AppManifest;
  window: AppRuntimeWindow;
  surface: AppSurface;
}

/** Revisions read, by revision directory; a published revision never changes. */
const MAX_REVISIONS = 64;
const revisions = new Map<string, Promise<RevisionInfo>>();

/** The `atd-app.json` and declared window of a revision, read once per revision. */
export function revisionInfo(files: AppRevisionFiles): Promise<RevisionInfo> {
  let pending = revisions.get(files.dir);
  if (!pending) {
    if (revisions.size >= MAX_REVISIONS) revisions.clear();
    pending = Promise.all([
      readAppManifest(files.appManifest),
      readAppPluginManifest(files.dir),
    ]).then(([manifest, plugin]) => ({ manifest, ...appWindowOf(plugin) }));
    revisions.set(files.dir, pending);
    // A failed read (a revision being collected, a disk error) is tried again next time.
    void pending.catch(() => revisions.delete(files.dir));
  }
  return pending;
}

export function pluginAppSummary(app: AppOverlay): AppSummary {
  return {
    id: app.id,
    name: app.name,
    description: app.description,
    ...(app.accentColor ? { accentColor: app.accentColor } : {}),
    currentVersion: app.currentVersion,
    revision: app.revision,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    // Its consent prompts are the capability prompts every plugin's go through.
    consents: [],
    migrated: true,
  };
}

/** The detail; `widgets` only once the current build's backend reported them, as for a legacy app. */
export function pluginAppDetail(app: AppOverlay, info: RevisionInfo, grants: AppGrants): AppDetail {
  return {
    ...pluginAppSummary(app),
    sourceTaskId: app.sourceTaskId,
    window: info.window,
    capabilities: info.manifest.capabilities,
    grants,
    widgets: app.widgetsRevision === app.revision ? app.widgets : [],
  };
}

/** An app category's module consent as a grant: each category stands for one module. */
export function pluginGrants(consents: Pick<CapabilityConsents, 'find'>, appId: string): AppGrants {
  const grants: AppGrants = {};
  for (const capability of APP_CAPABILITIES) {
    const record = consents.find({ pluginId: appId, module: APP_CAPABILITY_MODULES[capability] });
    if (record) grants[capability] = record.decision;
  }
  return grants;
}

/**
 * `PATCH /v1/apps/:appId/grants` for a migrated app: `granted` or `denied` decides its category's
 * module consent, with the scope and tier a prompt for that module would record (which also
 * answers a request waiting on it), and `null` revokes it, so the next use asks again. The whole
 * patch is checked before anything changes: a category the app's plugin does not declare is a
 * bad request. A category whose ops need no consent has nothing to answer and is left alone.
 */
export async function setPluginGrants(
  consents: Pick<CapabilityConsents, 'decide' | 'revoke'>,
  permissions: PluginPermissionSource,
  appId: string,
  patch: PatchAppGrantsRequest['grants'],
): Promise<void> {
  const view = permissions.view(appId);
  if (!view)
    throw new AppFailure(409, 'conflict', 'The app is not installed as a plugin right now.');
  const changes: {
    module: CapabilityModuleId;
    state: GrantState | null;
    now: ModuleConsent | null;
  }[] = [];
  for (const capability of APP_CAPABILITIES) {
    const state = patch[capability];
    if (state === undefined) continue;
    const module = APP_CAPABILITY_MODULES[capability];
    const now = moduleConsent(view, module);
    if (state !== null && !now)
      throw new AppFailure(400, 'bad_request', `The app does not use ${capability}.`);
    changes.push({ module, state, now });
  }
  for (const { module, state, now } of changes) {
    if (state === null) await consents.revoke({ pluginId: appId, module });
    else if (now && needsConsent(now.tier))
      await consents.decide({
        pluginId: appId,
        module,
        decision: state,
        tier: now.tier,
        permissionsHash: view.permissionsHash,
        scope: now.scope,
      });
  }
}

/**
 * What the shell's window loads for a migrated app: its current revision's `web/` (a revision
 * directory never changes, so a new build moves `webRoot`), the plugin's data store (seeded with
 * the app's own when it migrated) and the window that revision declares.
 */
export async function pluginRuntime(
  dataDir: string,
  app: AppOverlay,
  files: AppRevisionFiles,
): Promise<AppRuntime> {
  const { window, surface } = await revisionInfo(files);
  return {
    appId: app.id,
    name: app.name,
    version: app.currentVersion,
    revision: app.revision,
    webRoot: await realpath(files.web),
    dataStoreId: await PluginDataStores.for(dataDir).id(app.id),
    window,
    surface,
  };
}
