import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { FetchLimitError, type ReviewedRevision } from '@atd/plugin-kit/node';
import type { PluginHost } from '../../plugins/host.js';
import { AppPaths } from '../paths.js';
import { APP_PLUGIN_MANIFEST, APP_SERVER_ENTRY, type AppPluginManifest } from './manifest.js';

/**
 * An app build as a plugin revision (C38 §3): the build's files and the generated `plugin.json`,
 * published as a revision of the app's `agent` source. `version.json` stays out; its fields go to
 * the overlay. Publishing neither reviews nor enables the plugin: callers decide that.
 */

/** What a revision takes from a build directory, when present; nothing else is copied. */
export const APP_REVISION_ENTRIES = ['web', 'server', 'source', 'icon.svg', 'deps'] as const;

/**
 * A build over plugin-kit's bundle limits (50 MiB or 5000 files): it cannot be published, so the
 * build fails or the migration records it as the app's failure.
 */
export class AppRevisionTooLargeError extends Error {
  readonly code = 'app_revision_too_large';

  constructor(
    readonly appId: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppRevisionTooLargeError';
  }
}

export interface PublishAppRevisionInput {
  /**
   * A build directory: an assembled build draft, a legacy version (`versions/<n>`, a link that is
   * resolved once), or an earlier revision's directory. Its `plugin.json` and `version.json`, if
   * any, are not copied.
   */
  build: string;
  /** The generated manifest (`appPluginManifest`); its `name` is the app id. */
  manifest: AppPluginManifest;
  /** The task the revision is published for: the app's source task. */
  taskId: string;
}

/**
 * Stages a build's files with `manifest` in scratch under `<dataDir>/apps/.work/` (a `draft-`
 * directory, which `AppService`'s leftover sweep removes after a crash) and publishes them
 * through `PluginHost.publishAgentPlugin`. Answers the revision with its permissions hash, which
 * is what `acceptReview` takes. Identical files publish the same revision again. Throws
 * `AppRevisionTooLargeError` for a build over the kit's limits; any other failure as it came.
 */
export async function publishAppRevision(
  host: PluginHost,
  input: PublishAppRevisionInput,
): Promise<ReviewedRevision> {
  const appId = input.manifest.name;
  const scratch = path.join(new AppPaths(host.dataDir).workDir, `draft-plugin-${randomUUID()}`);
  try {
    await stageAppRevision(input.build, scratch, input.manifest);
    const installed = await host
      .publishAgentPlugin({ dir: scratch, taskId: input.taskId })
      .catch((error: unknown) => {
        if (error instanceof FetchLimitError)
          throw new AppRevisionTooLargeError(appId, `The app is too large: ${error.message}`);
        throw error;
      });
    return {
      revision: installed.revision,
      permissionsHash: installed.fingerprint.permissionsHash,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Copies the revision entries of `build` and writes `manifest` beside them into `dir`. */
async function stageAppRevision(build: string, dir: string, manifest: AppPluginManifest) {
  const source = await realpath(build);
  await mkdir(dir, { recursive: true });
  for (const entry of APP_REVISION_ENTRIES) {
    const from = path.join(source, entry);
    if (!(await lstat(from).catch(() => null))) continue;
    await cp(from, path.join(dir, entry), { recursive: true, verbatimSymlinks: true });
  }
  await writeFile(path.join(dir, APP_PLUGIN_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Where a revision's files are, for the web root, the source restore, the icon and the backend. */
export interface AppRevisionFiles {
  /** The revision directory itself (plugin-kit `revisionDir`). */
  dir: string;
  web: string;
  /** The source snapshot an edit restores, with its `atd-app.json`. */
  source: string;
  appManifest: string;
  icon: string;
  /** The backend entry; absent from a build without `server/`. */
  server: string;
  manifest: string;
}

/**
 * The files of revision `revision` of app `appId`. A revision directory never changes once
 * published, and plugin-kit keeps every revision a kept version names (the overlay retains them).
 */
export function appRevisionFiles(
  host: PluginHost,
  appId: string,
  revision: string,
): AppRevisionFiles {
  const dir = host.installer.revisionDir(appId, revision);
  return {
    dir,
    web: path.join(dir, 'web'),
    source: path.join(dir, 'source'),
    appManifest: path.join(dir, 'source', 'atd-app.json'),
    icon: path.join(dir, 'icon.svg'),
    server: path.join(dir, APP_SERVER_ENTRY),
    manifest: path.join(dir, APP_PLUGIN_MANIFEST),
  };
}
