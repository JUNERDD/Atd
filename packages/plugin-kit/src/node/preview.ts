import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { invalidManifest } from '../formats/errors.js';
import { normalizePlugin } from '../formats/index.js';
import type { FetchableSourceSpec, PluginSourceSpec } from '../model/manifest.js';
import { isAgentReservedName, isPluginName } from '../model/names.js';
import type { InstallPreview } from '../model/preview.js';
import { BASELINE_REVIEWED_SCOPE, type PreviewPermissions } from '../model/review.js';
import type { PluginStateFile } from '../model/records.js';
import { checkEngine } from '../resolve/engine.js';
import { currentScope, permissionDiff, scopeCovers, type CurrentScope } from '../resolve/review.js';
import { fetchSource, sourceFallbackName, type FetchedSource } from './fetch.js';
import { fetchLocal } from './fetch-local.js';
import { computeFingerprint } from './fingerprint.js';
import { createNodeFs } from './fs.js';
import { hashTree } from './hash.js';
import type { InstallerContext } from './lifecycle.js';
import { buildReview } from './review.js';
import { removeExpiredStaging, stagingPaths, writePreview } from './staging.js';

/**
 * The permission part of a preview. A new plugin's install preview is its review, so it never
 * needs another; a new agent publish has had no review (the baseline scope applies); an update
 * is compared with the scope the user last reviewed.
 */
function previewPermissions(
  id: string,
  source: PluginSourceSpec,
  scope: CurrentScope,
  installed: boolean,
  state: PluginStateFile,
): PreviewPermissions {
  const stored = Object.hasOwn(state.reviews, id) ? state.reviews[id] : undefined;
  const reviewed =
    installed || source.kind === 'agent' ? (stored ?? BASELINE_REVIEWED_SCOPE) : null;
  return {
    hash: scope.permissionsHash,
    diff: permissionDiff(reviewed, scope),
    needsReview: reviewed !== null && !scopeCovers(reviewed, scope),
  };
}

/**
 * Normalizes, hashes and fingerprints a fetched staging tree and stores the preview. The caller
 * owns the staging generation and removes it if this throws.
 */
async function completePreview(
  context: InstallerContext,
  previewId: string,
  fetched: FetchedSource,
): Promise<InstallPreview> {
  const { paths, clock } = context;
  const staging = stagingPaths(paths.staging, previewId);
  for (const warning of fetched.warnings ?? []) {
    context.logger.warn(warning, { source: fetched.source });
  }
  const fs = createNodeFs(staging.tree);
  const plugin = await normalizePlugin(fs, { fallbackName: sourceFallbackName(fetched.source) });
  if (!isPluginName(plugin.manifest.name)) {
    throw new Error(`"${plugin.manifest.name}" is not a valid plugin name.`);
  }
  if (fetched.source.kind === 'agent' && plugin.format !== 'agent-plugins') {
    throw new Error('A plugin built by an agent must be an Agent Plugins bundle (plugin.json).');
  }
  if (fetched.source.kind !== 'agent' && isAgentReservedName(plugin.manifest.name)) {
    throw new Error(
      `"${plugin.manifest.name}" has the form of an app's id, which only apps built in Atd may use; rename the plugin to install it.`,
    );
  }
  if (fetched.source.kind === 'catalog' && plugin.manifest.name !== fetched.source.id) {
    throw invalidManifest(
      `Catalog plugin "${fetched.source.id}" declared manifest name "${plugin.manifest.name}"; the manifest name must match the catalog id.`,
    );
  }
  if (
    fetched.source.kind === 'catalog' &&
    context.fetch.signedCatalog &&
    plugin.manifest.version !== fetched.resolved.version
  ) {
    throw invalidManifest('The manifest version differs from the signed plugin catalog.');
  }
  const revision = await hashTree(staging.tree);
  const fingerprint = await computeFingerprint(plugin, staging.tree);
  const review = await buildReview(plugin, fs, fetched.source, fingerprint);
  const current = (await context.store.readRegistry()).plugins.find(
    (installed) => installed.id === plugin.manifest.name,
  );
  const state = await context.store.readState();
  const scope = currentScope(plugin, fingerprint);
  const engine = checkEngine(plugin, context.hostApiVersion);
  const preview: InstallPreview = {
    previewId,
    expiresAt: new Date(clock.now().getTime() + context.previewTtlMs).toISOString(),
    source: fetched.source,
    resolved: fetched.resolved,
    revision,
    plugin,
    fingerprint,
    ...(current === undefined
      ? {}
      : { existing: { revision: current.revision, source: current.source } }),
    review,
    permissions: previewPermissions(
      plugin.manifest.name,
      fetched.source,
      scope,
      current !== undefined,
      state,
    ),
    ...(engine === undefined ? {} : { engine }),
  };
  await writePreview(paths.staging, preview);
  return preview;
}

/**
 * Runs `stage` in a fresh staging generation and completes its preview. Fetching runs outside the
 * mutex so slow downloads do not block state changes; only the expiry sweep is serialized.
 */
async function stagePreview(
  context: InstallerContext,
  stage: (paths: { tree: string; workDir: string }) => Promise<FetchedSource>,
): Promise<InstallPreview> {
  const { paths, clock } = context;
  await context.mutex.run(() => removeExpiredStaging(paths.staging, clock.now(), context.fetching));
  const previewId = randomUUID();
  const staging = stagingPaths(paths.staging, previewId);
  context.fetching.add(previewId);
  try {
    await mkdir(staging.work, { recursive: true });
    const fetched = await stage({ tree: staging.tree, workDir: staging.work });
    await rm(staging.work, { recursive: true, force: true });
    return await completePreview(context, previewId, fetched);
  } catch (error) {
    await rm(staging.dir, { recursive: true, force: true });
    throw error;
  } finally {
    context.fetching.delete(previewId);
  }
}

/** Fetches `source` into a fresh staging generation and previews it. */
export function previewSource(
  context: InstallerContext,
  source: FetchableSourceSpec,
): Promise<InstallPreview> {
  return stagePreview(context, (paths) => fetchSource(source, paths, context.fetch));
}

/**
 * Copies an agent-built bundle directory (it is never run or built here) into staging and
 * previews it as an `agent` source published by `taskId`.
 */
export function previewPublish(
  context: InstallerContext,
  dir: string,
  taskId: string,
): Promise<InstallPreview> {
  return stagePreview(context, async (paths) => {
    const copied = await fetchLocal(dir, paths.tree, context.fetch.limits);
    return { ...copied, source: { kind: 'agent', taskId } };
  });
}
