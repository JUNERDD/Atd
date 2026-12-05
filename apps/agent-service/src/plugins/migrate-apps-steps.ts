import { lstat, mkdir, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import {
  APP_CAPABILITIES,
  APP_CAPABILITY_MODULES,
  errorMessage,
  needsConsent,
  type CapabilityModuleId,
  type GrantState,
} from '@atd/agent-contracts';
import type { CapabilityConsents, PluginPermissionSource } from '../capabilities/index.js';
import { isErrnoCode } from '../config-lock.js';
import type { AppPaths } from '../apps/paths.js';
import type { AppRecord } from '../apps/records.js';
import { appPluginManifest, MIGRATED_APP_NETWORK } from '../apps/plugin/manifest.js';
import type { AppOverlayStore } from '../apps/plugin/overlay-store.js';
import { AppRevisionTooLargeError, publishAppRevision } from '../apps/plugin/revision.js';
import type { Logger } from '../logging.js';
import { moduleConsent } from './consent-overview.js';
import type { PluginHost } from './host.js';
import {
  legacyBuilds,
  overlayOf,
  type LegacyBuild,
  type PublishedBuild,
} from './migrate-apps-legacy.js';
import { PluginDataStores } from './surfaces/data-stores.js';

/** What moving one app touches: the plugin host, the overlay, consents and the legacy files. */
export interface AppMigrationContext {
  host: PluginHost;
  overlay: AppOverlayStore;
  consents: Pick<CapabilityConsents, 'decide' | 'revoke'>;
  permissions: PluginPermissionSource;
  paths: AppPaths;
  log: Logger;
}

/** A part of an app that moves out of its legacy directory (by rename, on the same volume). */
interface MovedPart {
  name: 'data' | 'widgets' | 'diagnostics';
  legacy: string;
  moved: string;
}

/**
 * The data, widget snapshots and diagnostics of an app, from their legacy place to their plugin
 * place, in the order they move. The data directory is the plugin's (`<dataDir>/plugins/data/
 * <id>`, plugin-kit `installer.dataDir`, which would create it), the rest the overlay's.
 */
function movedParts(ctx: AppMigrationContext, appId: string): MovedPart[] {
  return [
    {
      name: 'data',
      legacy: ctx.paths.data(appId),
      moved: path.join(ctx.host.dataDir, 'plugins', 'data', appId),
    },
    { name: 'widgets', legacy: ctx.paths.widgets(appId), moved: ctx.overlay.paths.widgets(appId) },
    {
      name: 'diagnostics',
      legacy: ctx.paths.diagnostics(appId),
      moved: ctx.overlay.paths.diagnostics(appId),
    },
  ];
}

async function present(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return false;
    throw error;
  }
}

/**
 * Moves a part in. A rename replaces an empty directory already at the target (plugin-kit creates
 * a plugin's data directory on first use) and fails on one with files, so nothing is merged.
 */
async function moveIn(part: MovedPart): Promise<void> {
  if (!(await present(part.legacy))) return;
  await mkdir(path.dirname(part.moved), { recursive: true });
  await rename(part.legacy, part.moved);
}

/**
 * Moves a part back, whichever step moved it. Nothing writes the legacy place while the migration
 * runs, so a part found in both places is left alone (the undo then stops short of removing
 * anything), unless the moved one is an empty directory, which the removal that follows deletes.
 */
async function moveBack(part: MovedPart): Promise<void> {
  if (!(await present(part.moved))) return;
  if (!(await present(part.legacy))) return rename(part.moved, part.legacy);
  const empty = await readdir(part.moved).then(
    (names) => names.length === 0,
    () => false,
  );
  if (!empty) throw new Error(`The app's ${part.name} is in both places; neither was replaced.`);
}

/** Publishes one kept version as a revision of the app's plugin, with the migration's network. */
async function publish(
  ctx: AppMigrationContext,
  record: AppRecord,
  build: LegacyBuild,
): Promise<PublishedBuild> {
  const manifest = appPluginManifest({
    appId: record.id,
    version: build.version.n,
    manifest: build.manifest,
    hasServer: build.hasServer,
    network: MIGRATED_APP_NETWORK,
  });
  const reviewed = await publishAppRevision(ctx.host, {
    build: build.dir,
    manifest,
    taskId: record.sourceTaskId,
  });
  return { ...build, ...reviewed };
}

/**
 * The consents the app's answers become (C38 §6): each category's `granted` or `denied` as its
 * module's consent, a category never asked nothing, plus the revocable migration grant of `net`
 * for any host. Each is recorded with the scope and tier a prompt for the module would record
 * (`moduleConsent`); a module the plugin asks no consent for is skipped. An app the apps service
 * already loaded keeps its answers as module consents and its record's `grants` empty
 * (apps/legacy-permissions.ts `handOverGrants`), so this leaves those in place and adds `net`.
 */
async function applyGrants(ctx: AppMigrationContext, record: AppRecord): Promise<void> {
  const view = ctx.permissions.view(record.id);
  if (!view) throw new Error('The plugin permissions of the app could not be read.');
  const answers = new Map<CapabilityModuleId, GrantState>();
  for (const capability of APP_CAPABILITIES) {
    const state = record.grants[capability];
    if (state) answers.set(APP_CAPABILITY_MODULES[capability], state);
  }
  answers.set('net', 'granted');
  for (const [module, decision] of answers) {
    const now = moduleConsent(view, module);
    if (!now || !needsConsent(now.tier)) continue;
    await ctx.consents.decide({
      pluginId: record.id,
      module,
      decision,
      tier: now.tier,
      permissionsHash: view.permissionsHash,
      scope: now.scope,
    });
  }
}

/**
 * Moves one legacy app into an `agent` plugin, in C38 §5 order: publishes every kept version
 * (oldest first, the current one last) with `taskId` = the app's source task; writes the overlay;
 * seeds the plugin's web data store with the app's; moves the data, widget snapshots and
 * diagnostics; accepts the current revision's review and turns the plugin on; records the
 * consents. Throws at the first failure, leaving the undo to `undoApp`.
 *
 * An older version over plugin-kit's size limits is left out of the plugin's versions (it stays in
 * the legacy backup): it can never become a revision, and failing the app for it would keep the
 * app from migrating until twenty newer builds pruned it. The current version over the limits
 * fails the app, which then stays a legacy app.
 */
export async function migrateApp(ctx: AppMigrationContext, record: AppRecord): Promise<void> {
  const { others, current } = await legacyBuilds(ctx.paths, record);
  const published: PublishedBuild[] = [];
  for (const build of others) {
    try {
      published.push(await publish(ctx, record, build));
    } catch (error) {
      if (!(error instanceof AppRevisionTooLargeError)) throw error;
      ctx.log.warn(
        'An older app version is too large to become a plugin revision; it is left out.',
        {
          appId: record.id,
          version: build.version.n,
          error: error.message,
        },
      );
    }
  }
  const installed = await publish(ctx, record, current);
  published.push(installed);
  await ctx.overlay.change(record.id, (draft) => {
    if (draft) throw new Error('The app already has an overlay.');
    return overlayOf(record, published);
  });
  await PluginDataStores.for(ctx.host.dataDir).seed(record.id, record.dataStoreId);
  for (const part of movedParts(ctx, record.id)) await moveIn(part);
  await ctx.host.acceptReview(record.id, {
    revision: installed.revision,
    permissionsHash: installed.permissionsHash,
  });
  await ctx.host.setPluginEnabled(record.id, true);
  await applyGrants(ctx, record);
}

/**
 * Undoes a migration of `appId` from any point, the ones a crash left included, and answers null
 * once the app is the legacy app it was, or why it is not yet. In order:
 * 1. Moves the diagnostics, widget snapshots and data back. A part that cannot move back stops the
 *    undo here, so the app stays whole as a plugin rather than losing that part: removing the
 *    overlay deletes its directory, and uninstalling deletes `plugins/data/<id>`.
 * 2. Revokes the migration grant of `net`. The app's module consents stay: they are the answers
 *    it had as a legacy app, which keeps them in the same ledger (apps/legacy-permissions.ts).
 * 3. Removes the overlay, which also ends its retention of the published revisions. It goes
 *    before the uninstall: a plugin left without an overlay is cleaned up by the next pass, while
 *    an overlay left without its plugin would be served as a migrated app with no files.
 * 4. Uninstalls the plugin, which collects its revisions.
 * The seeded data store id stays: `PluginDataStores` keeps ids after a plugin's removal by design,
 * and seeding the same id again is a no-op.
 */
export async function undoApp(ctx: AppMigrationContext, appId: string): Promise<string | null> {
  try {
    for (const part of movedParts(ctx, appId).reverse()) await moveBack(part);
  } catch (error) {
    return `Its files could not be moved back: ${errorMessage(error)}`;
  }
  const problems: string[] = [];
  await ctx.consents.revoke({ pluginId: appId, module: 'net' }).catch((error: unknown) => {
    problems.push(`Its network grant could not be revoked: ${errorMessage(error)}`);
  });
  try {
    if (ctx.overlay.find(appId)) await ctx.overlay.remove(appId);
    if (await ctx.host.installer.get(appId)) await ctx.host.uninstall(appId);
  } catch (error) {
    problems.push(`It could not be removed from the plugins: ${errorMessage(error)}`);
  }
  return problems.length ? problems.join(' ') : null;
}
