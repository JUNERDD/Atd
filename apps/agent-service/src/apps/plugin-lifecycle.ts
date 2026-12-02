import { rm } from 'node:fs/promises';
import { AppFailure, appNotFound } from './errors.js';
import { readAppPluginManifest } from './plugin/manifest.js';
import type { AppOverlayVersion } from './plugin/overlay-records.js';
import { appRevisionFiles, publishAppRevision } from './plugin/revision.js';
import {
  acceptAppRevision,
  nextBuild,
  nextVersionNumber,
  readAppManifest,
} from './plugin-versions.js';
import type { AppService } from './service.js';

/**
 * Reverting, deleting and clearing an app that became a plugin (C38 §8); lifecycle.ts dispatches
 * here and keeps the legacy apps' own.
 */

/**
 * Publishes version `n`'s revision directory again, unchanged and with its own `plugin.json`, as
 * the app's next version, and reviews it as a build would be (C39 U8); the app takes that
 * version's name, description, accent color and purposes. History is never rewritten, and the
 * app's data stays as it is.
 */
export async function revertPluginApp(service: AppService, appId: string, n: number) {
  const host = await service.host();
  await service.overlay.change(appId, async (draft) => {
    if (!draft) throw appNotFound(appId);
    const old = draft.versions.find((version) => version.n === n);
    if (!old) throw new AppFailure(404, 'not_found', `Version ${n} of ${appId} is not kept.`);
    const files = appRevisionFiles(host, appId, old.revision);
    const [manifest, plugin] = await Promise.all([
      readAppManifest(files.appManifest),
      readAppPluginManifest(files.dir),
    ]);
    const reviewed = await publishAppRevision(host, {
      build: files.dir,
      manifest: plugin,
      taskId: draft.sourceTaskId,
    });
    await acceptAppRevision(host, appId, reviewed);
    const now = new Date().toISOString();
    const build = nextBuild(draft);
    const version: AppOverlayVersion = {
      n: nextVersionNumber(draft),
      revision: reviewed.revision,
      build,
      createdAt: now,
      updatedAt: now,
      summary: `Reverted to version ${n}.`,
      ...(old.typecheck ? { typecheck: old.typecheck } : {}),
    };
    const { purposes: _purposes, accentColor: _accentColor, ...rest } = draft;
    return {
      ...rest,
      name: manifest.name,
      description: manifest.description,
      ...(manifest.accentColor ? { accentColor: manifest.accentColor } : {}),
      ...(manifest.purposes ? { purposes: manifest.purposes } : {}),
      currentVersion: version.n,
      versions: [version, ...draft.versions],
      revision: build,
      updatedAt: now,
    };
  });
}

/**
 * Deletes a migrated app, in this order: stops its backend; removes its overlay (diagnostics and
 * widget snapshots included), so nothing lists or serves it any more; uninstalls its plugin, which
 * takes its revisions, data and consents; removes the legacy directory kept as its backup since it
 * migrated. A crash in between leaves a plugin without an app, never an app without its files.
 * The plugin's web data store id stays recorded, as `PluginDataStores` keeps every id by design;
 * the store's contents go with the renderer's `userApp.clearData { forget: true }` after a delete.
 */
export async function deletePluginApp(service: AppService, appId: string): Promise<void> {
  await service.backends.forget(appId);
  await service.overlay.remove(appId);
  const host = await service.host();
  if (await host.installer.get(appId)) await host.uninstall(appId);
  await rm(service.paths.app(appId), { recursive: true, force: true });
}

/** A migrated app's data directory: its plugin's (`<dataDir>/plugins/data/<appId>`). */
export async function pluginDataDir(service: AppService, appId: string): Promise<string> {
  return (await service.host()).installer.dataDir(appId);
}
