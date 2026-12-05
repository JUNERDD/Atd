import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  APP_ID_PATTERN,
  APP_MAX_VERSIONS,
  AppManifestSchema,
  parse,
  type AppManifest,
  type AppVersion,
} from '@atd/agent-contracts';
import type { ReviewedRevision } from '@atd/plugin-kit/node';
import { isErrnoCode } from '../config-lock.js';
import type { AppPaths } from '../apps/paths.js';
import { readRecord, type AppRecord } from '../apps/records.js';
import { currentBuild, listVersions, readVersion } from '../apps/versions.js';
import { APP_SERVER_ENTRY } from '../apps/plugin/manifest.js';
import type { AppOverlay } from '../apps/plugin/overlay-records.js';

/**
 * What the migration reads of a legacy app under `<dataDir>/apps/` (apps/paths.ts), through the
 * legacy readers and without writing there: the app service, which owns those files, waits until
 * the migration settled (plugins/apps-migration-gate.ts).
 */

const APP_ID = new RegExp(APP_ID_PATTERN);

/** One kept version of a legacy app, as the migration publishes it. */
export interface LegacyBuild {
  /** Its `version.json`; `revision` is its legacy build revision, the overlay version's `build`. */
  version: AppVersion;
  /** Its files: the version's link or plain directory, or for the current one the record's build. */
  dir: string;
  manifest: AppManifest;
  hasServer: boolean;
}

/** A legacy build once published, with the plugin revision that holds it. */
export type PublishedBuild = LegacyBuild & ReviewedRevision;

/** The ids of the legacy app directories, sorted; none when there is no `apps/` directory. */
export async function legacyAppIds(paths: AppPaths): Promise<string[]> {
  const entries = await readdir(paths.root, { withFileTypes: true }).catch((error: unknown) => {
    if (isErrnoCode(error, 'ENOENT')) return [];
    throw error;
  });
  return entries
    .filter((entry) => entry.isDirectory() && APP_ID.test(entry.name))
    .map(({ name }) => name)
    .sort();
}

/**
 * The app's record as the legacy store reads it (an `app.json` from before build revisions is
 * upgraded). Throws when it does not parse or names another app: the legacy store hides such an
 * app, so the migration leaves it alone.
 */
export async function readLegacyApp(paths: AppPaths, appId: string): Promise<AppRecord> {
  const record = readRecord(JSON.parse(await readFile(paths.appFile(appId), 'utf8')));
  if (record.id !== appId) throw new Error(`The record of ${appId} names another app.`);
  return record;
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

async function legacyBuild(version: AppVersion, dir: string): Promise<LegacyBuild> {
  const text = await readFile(path.join(dir, 'source', 'atd-app.json'), 'utf8');
  return {
    version,
    dir,
    manifest: parse(AppManifestSchema, JSON.parse(text)),
    hasServer: await present(path.join(dir, APP_SERVER_ENTRY)),
  };
}

/**
 * The versions to publish: the kept ones oldest first (`others`), then the current one, so the
 * plugin's installed revision ends up being the app's current build. The current version's files
 * are the build its record names (`currentBuild`), with the record's revision. A version whose
 * build is newer than the record's never landed (an interrupted build, which the app service's
 * recovery drops), so it is left out. Throws when the current version's link names another build
 * than the record does: an interrupted in-place build that the app service repairs when it loads
 * the app, so a later start migrates it.
 */
export async function legacyBuilds(
  paths: AppPaths,
  record: AppRecord,
): Promise<{ others: LegacyBuild[]; current: LegacyBuild }> {
  const build = await currentBuild(paths, record);
  const linked = await realpath(paths.version(record.id, record.currentVersion));
  if (linked !== (await realpath(build)))
    throw new Error(
      `Version ${record.currentVersion} does not point at the build the app's record names; it is repaired when the app loads.`,
    );
  const current = await readVersion(paths, record.id, record.currentVersion);
  const kept = (await listVersions(paths, record.id))
    .filter(({ n, revision }) => n !== record.currentVersion && revision <= record.revision)
    .slice(0, APP_MAX_VERSIONS - 1)
    .reverse();
  const others: LegacyBuild[] = [];
  for (const version of kept)
    others.push(await legacyBuild(version, paths.version(record.id, version.n)));
  return { others, current: await legacyBuild({ ...current, revision: record.revision }, build) };
}

/**
 * The app's overlay (C38 §3) from its record and its published versions: the record's name,
 * description, accent, source task, purposes, widgets, build revision and times, and per version
 * its plugin revision, its legacy build revision as `build`, and its times, run, note and check.
 */
export function overlayOf(record: AppRecord, published: readonly PublishedBuild[]): AppOverlay {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    ...(record.accentColor ? { accentColor: record.accentColor } : {}),
    sourceTaskId: record.sourceTaskId,
    currentVersion: record.currentVersion,
    versions: published.map(({ version, revision }) => ({
      n: version.n,
      revision,
      build: version.revision,
      createdAt: version.createdAt,
      updatedAt: version.updatedAt,
      ...(version.runId ? { runId: version.runId } : {}),
      summary: version.summary,
      typecheck: version.typecheck,
    })),
    ...(record.purposes ? { purposes: record.purposes } : {}),
    widgets: record.widgets,
    widgetsRevision: record.widgetsRevision,
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
