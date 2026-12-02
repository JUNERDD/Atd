import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  APP_CAPABILITIES,
  AppManifestSchema,
  parse,
  type AppRuntime,
  type PatchAppGrantsRequest,
} from '@atd/agent-contracts';
import type { AppConsents } from './consents.js';
import type { AppPaths } from './paths.js';
import type { AppRecord } from './records.js';
import type { AppStore } from './store.js';
import { currentBuild } from './versions.js';

/**
 * The `/v1/apps` reads and grant changes of an app that has not migrated, from its legacy record
 * and build directories; plugin-views.ts has a migrated app's.
 */

/** Sets or forgets the record's grants, then settles the pending consents waiting on them. */
export async function setLegacyGrants(
  store: AppStore,
  consents: AppConsents,
  appId: string,
  patch: PatchAppGrantsRequest['grants'],
): Promise<void> {
  const app = await store.change(appId, (draft) => {
    if (!draft) throw new Error('The app is gone.');
    const grants = { ...draft.grants };
    for (const capability of APP_CAPABILITIES) {
      const state = patch[capability];
      if (state === undefined) continue;
      if (state === null) delete grants[capability];
      else grants[capability] = state;
    }
    return { ...draft, grants, updatedAt: new Date().toISOString() };
  });
  consents.answer(appId, app.grants);
}

/**
 * The current build's `web/` and the window surface that build's own source snapshot asks for, as
 * a revert reads it, so a reverted version brings back its window as well as its page.
 */
export async function legacyRuntime(paths: AppPaths, app: AppRecord): Promise<AppRuntime> {
  const build = await currentBuild(paths, app);
  const webRoot = await realpath(path.join(build, 'web'));
  const manifest = parse(
    AppManifestSchema,
    JSON.parse(await readFile(path.join(build, 'source', 'atd-app.json'), 'utf8')),
  );
  return {
    appId: app.id,
    name: app.name,
    version: app.currentVersion,
    revision: app.revision,
    webRoot,
    dataStoreId: app.dataStoreId,
    window: app.window,
    surface: manifest.window.surface ?? 'opaque',
  };
}
