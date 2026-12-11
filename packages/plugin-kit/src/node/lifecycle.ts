import { mkdir, rename, rm, stat } from 'node:fs/promises';
import type { PluginSourceSpec } from '../model/manifest.js';
import type { InstallPreview } from '../model/preview.js';
import {
  MAX_PUBLISHED_REVISIONS,
  type InstalledPlugin,
  type PublishedRevision,
} from '../model/records.js';
import type { Clock, Logger, SecretStore } from '../ports.js';
import { currentScope, reviewRecord } from '../resolve/review.js';
import { sourceIdentity, type FetchContext } from './fetch.js';
import { checkSignedCatalogPreview } from './fetch-catalog.js';
import { collectGarbage, type RevisionRef } from './gc.js';
import type { Mutex } from './mutex.js';
import { readPreview, removeExpiredStaging, stagingPaths } from './staging.js';
import type { Store, StorePaths } from './store.js';

/** Everything the install lifecycle shares with the installer facade. */
export interface InstallerContext {
  paths: StorePaths;
  store: Store;
  mutex: Mutex;
  secrets: SecretStore;
  clock: Clock;
  logger: Logger;
  fetch: FetchContext;
  previewTtlMs: number;
  /** Staging generations still being fetched, which expiry cleanup must skip. */
  fetching: Set<string>;
  /** The host API version `engines.atd` is checked against (C4). */
  hostApiVersion: string;
  /** Revisions the host still uses outside runs (resident runtimes); GC keeps them. */
  retainedRevisions: () => Iterable<RevisionRef>;
}

/** Same plugin id, different source identity. */
export class PluginConflictError extends Error {
  constructor(
    readonly pluginId: string,
    message: string,
  ) {
    super(message);
    this.name = 'PluginConflictError';
  }
}

function describeSource(source: PluginSourceSpec): string {
  switch (source.kind) {
    case 'local':
      return source.path;
    case 'npm':
      return `npm ${source.spec}`;
    case 'git':
      return source.subdir === undefined ? source.url : `${source.url} (${source.subdir})`;
    case 'catalog':
      return `catalog ${source.id}`;
    case 'agent':
      return 'an agent task';
  }
}

/** Removes superseded revisions that no run references. Callers hold the mutex. */
export async function runGarbageCollection(context: InstallerContext): Promise<void> {
  const registry = await context.store.readRegistry();
  const refs = await context.store.readRefs();
  const removed = await collectGarbage(
    context.paths.revisions,
    registry,
    refs,
    context.retainedRevisions(),
  );
  if (removed.length > 0) context.logger.info('Removed unused plugin revisions', { removed });
}

export async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * The published revisions an agent source keeps, newest first and at most
 * `MAX_PUBLISHED_REVISIONS`; other sources keep none.
 */
function publishedHistory(
  preview: InstallPreview,
  current: InstalledPlugin | undefined,
  now: string,
): PublishedRevision[] {
  if (preview.source.kind !== 'agent') return [];
  const published = { revision: preview.revision, publishedAt: now, taskId: preview.source.taskId };
  const earlier = (current?.history ?? []).filter((entry) => entry.revision !== preview.revision);
  return [published, ...earlier].slice(0, MAX_PUBLISHED_REVISIONS);
}

/**
 * Publishes a preview. State is read before any file moves so a malformed state file stops the
 * install early, and a new plugin is written to `disabled` (and, unless an agent published it,
 * its reviewed scope to `reviews`) before it appears in the registry. An update keeps the scope
 * the user last reviewed, so anything it adds waits for `acceptReview`.
 */
export function installPreview(
  context: InstallerContext,
  previewId: string,
): Promise<InstalledPlugin> {
  const { paths, store, clock } = context;
  return context.mutex.run(async () => {
    await removeExpiredStaging(paths.staging, clock.now(), context.fetching);
    const preview = await readPreview(paths.staging, previewId);
    if (preview === null) {
      throw new Error(`The install preview "${previewId}" does not exist or has expired.`);
    }
    const id = preview.plugin.manifest.name;
    if (preview.source.kind === 'catalog' && context.fetch.signedCatalog) {
      await context.fetch.signedCatalog.withSnapshot((snapshot) =>
        checkSignedCatalogPreview(snapshot, id, preview.resolved, context.fetch.limits.maxBytes),
      );
    }
    const registry = await store.readRegistry();
    const state = await store.readState();
    const current = registry.plugins.find((installed) => installed.id === id);
    if (
      current !== undefined &&
      sourceIdentity(current.source) !== sourceIdentity(preview.source)
    ) {
      throw new PluginConflictError(
        id,
        `A plugin named "${id}" is already installed from ${describeSource(current.source)}.`,
      );
    }
    const staging = stagingPaths(paths.staging, previewId);
    const target = paths.revision(id, preview.revision);
    await mkdir(paths.pluginRevisions(id), { recursive: true });
    // Revisions are content hashes, so an existing directory already holds identical files.
    if (!(await exists(target))) await rename(staging.tree, target);
    await rm(staging.dir, { recursive: true, force: true });

    const now = clock.now().toISOString();
    const record: InstalledPlugin = {
      id,
      source: preview.source,
      resolved: preview.resolved,
      revision: preview.revision,
      plugin: preview.plugin,
      fingerprint: preview.fingerprint,
      history: publishedHistory(preview, current, now),
      installedAt: current?.installedAt ?? now,
      updatedAt: now,
    };
    if (current === undefined) {
      if (!state.disabled.includes(id)) state.disabled.push(id);
      // Confirming a new plugin's preview is its review; an agent publish has had none.
      if (preview.source.kind !== 'agent') {
        state.reviews[id] = reviewRecord(
          preview.revision,
          currentScope(preview.plugin, preview.fingerprint),
          now,
        );
      }
      await store.writeState(state);
      registry.plugins.push(record);
    } else {
      registry.plugins = registry.plugins.map((installed) =>
        installed.id === id ? record : installed,
      );
    }
    await store.writeRegistry(registry);
    await runGarbageCollection(context);
    return record;
  });
}

/**
 * Removes an installed plugin. Its state is cleared while it stays in `disabled`, so a failure
 * before the registry write can never leave it enabled with stale item switches or config.
 */
export function uninstallPlugin(context: InstallerContext, pluginId: string): Promise<void> {
  const { paths, store } = context;
  return context.mutex.run(async () => {
    const registry = await store.readRegistry();
    const record = registry.plugins.find((installed) => installed.id === pluginId);
    if (record === undefined) throw new Error(`The plugin "${pluginId}" is not installed.`);
    await store.updateState((state) => {
      delete state.items[pluginId];
      delete state.config[pluginId];
      delete state.reviews[pluginId];
      if (state.resident !== undefined) delete state.resident[pluginId];
      if (!state.disabled.includes(pluginId)) state.disabled.push(pluginId);
    });
    registry.plugins = registry.plugins.filter((installed) => installed.id !== pluginId);
    await store.writeRegistry(registry);
    await store.updateState((state) => {
      state.disabled = state.disabled.filter((id) => id !== pluginId);
    });
    for (const option of record.plugin.userConfig) {
      if (option.sensitive) await context.secrets.delete(pluginId, option.key);
    }
    await rm(paths.data(pluginId), { recursive: true, force: true });
    await runGarbageCollection(context);
  });
}
