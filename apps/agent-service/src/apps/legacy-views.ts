import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { AppManifestSchema, parse, type AppRuntime } from '@atd/agent-contracts';
import type { AppPaths } from './paths.js';
import type { AppRecord } from './records.js';
import { currentBuild } from './versions.js';

/**
 * The `/v1/apps` reads of an app that has not migrated, from its legacy record and build
 * directories; plugin-views.ts has a migrated app's. Its grants are module consents, which
 * plugin-views.ts reads and changes for every app.
 */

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
