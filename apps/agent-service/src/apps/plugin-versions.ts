import { readFile } from 'node:fs/promises';
import { AppManifestSchema, parse, type AppManifest, type AppVersion } from '@atd/agent-contracts';
import type { ReviewedRevision } from '@atd/plugin-kit/node';
import type { PluginHost } from '../plugins/host.js';
import type { AppOverlay, AppOverlayVersion } from './plugin/overlay-records.js';

/**
 * The version history of a migrated app, kept in its overlay (C38 §3): how a publish numbers its
 * version and build, how a kept version reads as the route's `AppVersion`, and what approving a
 * published revision means for its plugin (C39 U8).
 */

/** The next build revision: past every build the app's kept versions name. */
export function nextBuild(app: AppOverlay): number {
  return Math.max(app.revision, ...app.versions.map(({ build }) => build)) + 1;
}

/** The number of the app's next version. */
export function nextVersionNumber(app: AppOverlay): number {
  return Math.max(app.currentVersion, ...app.versions.map(({ n }) => n)) + 1;
}

/**
 * A kept version as `GET /v1/apps/:appId/versions` lists it: its build is the DTO's `revision`;
 * a version the overlay records without a note or type check (one the migration carried over
 * without them) reads as an empty note and a clean check.
 */
export function toAppVersion(version: AppOverlayVersion): AppVersion {
  return {
    n: version.n,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
    revision: version.build,
    ...(version.runId ? { runId: version.runId } : {}),
    summary: version.summary ?? '',
    typecheck: version.typecheck ?? { ok: true, errorCount: 0 },
  };
}

/**
 * A published build's `atd-app.json` (`source/atd-app.json` of a revision or a legacy version),
 * as its build validated it.
 */
export async function readAppManifest(file: string): Promise<AppManifest> {
  return parse(AppManifestSchema, JSON.parse(await readFile(file, 'utf8')));
}

/**
 * Approving an app build is its plugin's review (C39 U8): the revision a build or a revert just
 * published is recorded as reviewed, and the plugin is turned on when it is off, whether it is a
 * new app (a published plugin lands off) or one the user turned off and has now rebuilt.
 */
export async function acceptAppRevision(
  host: PluginHost,
  appId: string,
  reviewed: ReviewedRevision,
): Promise<void> {
  await host.acceptReview(appId, reviewed);
  if ((await host.installer.readState()).disabled.includes(appId))
    await host.setPluginEnabled(appId, true);
}
