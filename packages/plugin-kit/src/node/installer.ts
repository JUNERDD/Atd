import { mkdir } from 'node:fs/promises';
import { Value } from 'typebox/value';
import {
  SourceTaskIdSchema,
  type FetchableSourceSpec,
  type UserConfigOption,
} from '../model/manifest.js';
import type { InstallPreview } from '../model/preview.js';
import type {
  ConfigValues,
  InstalledPlugin,
  PluginStateFile,
  ResidentGrant,
} from '../model/records.js';
import type { ReviewedScope } from '../model/review.js';
import type { PluginRunSnapshot } from '../model/snapshot.js';
import {
  silentLogger,
  systemClock,
  type Clock,
  type Logger,
  type ReadonlyFs,
  type SecretStore,
} from '../ports.js';
import { applyConfig, collectConfig } from './config.js';
import { DEFAULT_CATALOG_URL } from './fetch-catalog.js';
import { isomorphicGitClone, type GitClone } from './fetch-git.js';
import { createNodeFs } from './fs.js';
import type { RevisionRef } from './gc.js';
import {
  installPreview,
  runGarbageCollection,
  uninstallPlugin,
  type InstallerContext,
} from './lifecycle.js';
import { DEFAULT_LIMITS } from './limits.js';
import { createMutex } from './mutex.js';
import { previewPublish, previewSource } from './preview.js';
import { renormalizeInstalled, type RenormalizeResult } from './renormalize.js';
import {
  acceptPluginReview,
  assertEnableable,
  setResidentGrant,
  type ReviewedRevision,
} from './reviews.js';
import { readPreview } from './staging.js';
import { createStore, storePaths } from './store.js';

export { DEFAULT_CATALOG_URL } from './fetch-catalog.js';
export { PluginConflictError } from './lifecycle.js';
export { PluginEngineError, PluginReviewConflictError } from './reviews.js';
export type { ReviewedRevision } from './reviews.js';
export type { RenormalizeResult } from './renormalize.js';
export type { RevisionRef } from './gc.js';
export type { GitClone, GitCloneInput } from './fetch-git.js';

/** Fetch and size limits applied to every staging generation. */
export interface FetchLimits {
  /** Total extracted bytes (default 50 MiB). */
  maxBytes: number;
  /** Total extracted files (default 5000). */
  maxFiles: number;
}

export interface PluginInstallerOptions {
  /** Directory the installer owns: registry.json, state.json, refs.json, revisions/, data/, staging/. */
  root: string;
  secrets: SecretStore;
  /** Lets the host create plugin data through its native path-confinement policy. */
  prepareDataDir?: (directory: string) => Promise<void>;
  /**
   * The host API version (`ATD_HOST_API_VERSION`, C4) that `engines.atd` ranges are checked
   * against in previews and when a plugin is turned on.
   */
  hostApiVersion: string;
  /**
   * Revisions the host still uses outside runs, such as resident runtimes; garbage collection
   * keeps them. Called on every collection.
   */
  retainedRevisions?: () => Iterable<RevisionRef>;
  clock?: Clock;
  logger?: Logger;
  /** npm registry base URL (default https://registry.npmjs.org). */
  npmRegistry?: string;
  /** Plugin catalog JSON URL (default https://atd.best/plugins/catalog.json). */
  catalogUrl?: string;
  /** Injected for tests; defaults to global fetch. */
  fetch?: typeof globalThis.fetch;
  limits?: Partial<FetchLimits>;
  /** How long an unconfirmed preview's staging survives (default 15 minutes). */
  previewTtlMs?: number;
  /**
   * Test seam for git sources: clones into a new directory and reports the checked-out commit.
   * Defaults to an isomorphic-git shallow clone over HTTPS.
   */
  gitClone?: GitClone;
}

/**
 * Owns installed plugin files and state. All writes are atomic; a malformed registry or state
 * file is preserved and reported, never overwritten. Methods are safe to call concurrently
 * (serialized internally).
 */
export interface PluginInstaller {
  /**
   * Fetches `source` into staging (local copy, git clone at the resolved commit, or npm tarball
   * verified against its SRI integrity; no lifecycle scripts ever run), normalizes it and keeps
   * the staging for `previewTtlMs`. Throws `InvalidPluginError` for an unusable bundle. The
   * preview carries the review document, the permissions hash and diff, and the engine check.
   */
  preview(source: FetchableSourceSpec): Promise<InstallPreview>;
  /**
   * Publishes a preview as an immutable revision. A new plugin lands disabled, with the scope its
   * preview showed recorded as reviewed. An existing plugin with the same id is updated in place
   * (state, config, approvals and the reviewed scope kept, so anything new waits for
   * `acceptReview`) only when its source has the same identity; otherwise this throws
   * `PluginConflictError`.
   */
  install(previewId: string): Promise<InstalledPlugin>;
  /**
   * Publishes a bundle an agent task built in `dir` (an Agent Plugins bundle; nothing in it is
   * run or built here) as an immutable revision of an `agent` source recording `taskId`. A new
   * plugin lands disabled with no reviewed scope, so only what installing always allowed runs
   * until `acceptReview`; publishing again updates it and keeps the newest
   * `MAX_PUBLISHED_REVISIONS` revisions (rollback publishes `revisionDir` of an older one).
   * Throws `PluginConflictError` when a plugin of another source has the same id.
   */
  publish(input: { dir: string; taskId: string }): Promise<InstalledPlugin>;
  /** Re-fetches an installed plugin's recorded source into a new preview (not `agent` sources). */
  previewUpdate(pluginId: string): Promise<InstallPreview>;
  /**
   * A preview `preview` or `previewUpdate` made, as it answered it, while it has not expired;
   * null otherwise. Lets another screen show the review of a preview it did not request.
   */
  readPreview(previewId: string): Promise<InstallPreview | null>;
  /**
   * Records the installed revision's whole scope as reviewed. Throws `PluginReviewConflictError`
   * when `reviewed` no longer names the installed revision and permissions hash.
   */
  acceptReview(pluginId: string, reviewed: ReviewedRevision): Promise<ReviewedScope>;
  /**
   * Records whether the installed runtime may keep running (C12), bound to its current
   * permissions hash. Granting throws unless the runtime declares `resident: true`.
   */
  setResidentGrant(pluginId: string, granted: boolean): Promise<ResidentGrant>;
  /** Removes the record, state, secrets and data dir; revision dirs go when unreferenced. */
  uninstall(pluginId: string): Promise<void>;
  /**
   * Normalizes every installed revision again with the current adapters and stores each model
   * that changed, so a plugin installed under earlier adapter rules follows today's (a component
   * an adapter now skips stops loading). Hosts call it once at startup, before reading the
   * catalog. Only the stored model changes: ids, sources, revisions, timestamps, state, config
   * and secrets stay, and an item switch whose component no longer loads is kept for a later
   * revision that brings it back. A revision that no longer loads as its plugin keeps no
   * components and reports an `invalid-manifest` error until it is updated or reinstalled, or
   * until a later call loads it again. It first migrates version 1 store files (backing each up
   * once as `<name>.v1.json`), recomputes fingerprints, and reports which plugins changed and
   * which now need review; it never changes a review.
   */
  renormalize(): Promise<RenormalizeResult>;

  list(): Promise<InstalledPlugin[]>;
  get(pluginId: string): Promise<InstalledPlugin | null>;
  /** Absolute path of a published revision directory. */
  revisionDir(pluginId: string, revision: string): string;
  /** Absolute path of a plugin's persistent data directory (created on demand). */
  dataDir(pluginId: string): Promise<string>;
  /** The installer-owned data path, without creating or resolving the directory. */
  dataPath(pluginId: string): string;
  /** Read-only view of a published revision. */
  revisionFs(pluginId: string, revision: string): ReadonlyFs;

  readState(): Promise<PluginStateFile>;
  /** Throws `PluginEngineError` when turning on an installed plugin whose engine range rejects the host. */
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<void>;
  setItemEnabled(pluginId: string, itemKey: string, enabled: boolean): Promise<void>;
  /**
   * Validates values against `options`; sensitive values go to the SecretStore, the rest to
   * state. A `null` value clears the key.
   */
  setConfig(
    pluginId: string,
    options: UserConfigOption[],
    values: Record<string, ConfigValues[string] | null>,
  ): Promise<void>;
  /** Non-sensitive values plus sensitive values read from the SecretStore. */
  readConfig(pluginId: string, options: UserConfigOption[]): Promise<ConfigValues>;

  /** Records that `runId` uses the revisions in `snapshot`, so GC keeps them. */
  retain(runId: string, snapshot: PluginRunSnapshot): Promise<void>;
  /** Drops `runId`'s references and garbage-collects unreferenced, superseded revisions. */
  release(runId: string): Promise<void>;
}

/** Adds or removes `value` so that its presence in `list` matches `present`. */
function setMembership(list: string[] | undefined, value: string, present: boolean): string[] {
  const without = (list ?? []).filter((entry) => entry !== value);
  return present ? [...without, value] : without;
}

/** Stores a per-plugin list, dropping the key when the list is empty. */
function putList(record: Record<string, string[]>, pluginId: string, list: string[]): void {
  if (list.length === 0) delete record[pluginId];
  else record[pluginId] = list;
}

export function createPluginInstaller(options: PluginInstallerOptions): PluginInstaller {
  const paths = storePaths(options.root);
  const store = createStore(paths);
  const mutex = createMutex();
  const context: InstallerContext = {
    paths,
    store,
    mutex,
    secrets: options.secrets,
    clock: options.clock ?? systemClock,
    logger: options.logger ?? silentLogger,
    fetch: {
      limits: { ...DEFAULT_LIMITS, ...options.limits },
      fetch: options.fetch ?? globalThis.fetch,
      npmRegistry: options.npmRegistry ?? 'https://registry.npmjs.org',
      catalogUrl: options.catalogUrl ?? DEFAULT_CATALOG_URL,
      gitClone: options.gitClone ?? isomorphicGitClone,
    },
    previewTtlMs: options.previewTtlMs ?? 15 * 60 * 1000,
    fetching: new Set(),
    hostApiVersion: options.hostApiVersion,
    retainedRevisions: options.retainedRevisions ?? (() => []),
  };
  const updateState = (change: (state: PluginStateFile) => void) =>
    mutex.run(() => store.updateState(change));

  return {
    preview: (source) => previewSource(context, source),
    install: (previewId) => installPreview(context, previewId),
    async publish({ dir, taskId }) {
      if (!Value.Check(SourceTaskIdSchema, taskId)) throw new Error('The task id is not valid.');
      const preview = await previewPublish(context, dir, taskId);
      return installPreview(context, preview.previewId);
    },
    async previewUpdate(pluginId) {
      const record = (await store.readRegistry()).plugins.find((plugin) => plugin.id === pluginId);
      if (record === undefined) throw new Error(`The plugin "${pluginId}" is not installed.`);
      if (record.source.kind === 'agent') {
        throw new Error(
          `The plugin "${pluginId}" was built by an agent; publish it again instead.`,
        );
      }
      return previewSource(context, record.source);
    },
    async readPreview(previewId) {
      const preview = await readPreview(paths.staging, previewId);
      return preview && Date.parse(preview.expiresAt) > context.clock.now().getTime()
        ? preview
        : null;
    },
    acceptReview: (pluginId, reviewed) => acceptPluginReview(context, pluginId, reviewed),
    setResidentGrant: (pluginId, granted) => setResidentGrant(context, pluginId, granted),
    uninstall: (pluginId) => uninstallPlugin(context, pluginId),
    renormalize: () => renormalizeInstalled(context),

    list: async () => (await store.readRegistry()).plugins,
    get: async (pluginId) =>
      (await store.readRegistry()).plugins.find((plugin) => plugin.id === pluginId) ?? null,
    revisionDir: (pluginId, revision) => paths.revision(pluginId, revision),
    dataPath: (pluginId) => paths.data(pluginId),
    async dataDir(pluginId) {
      const directory = paths.data(pluginId);
      if (options.prepareDataDir) await options.prepareDataDir(directory);
      else await mkdir(directory, { recursive: true });
      return directory;
    },
    revisionFs: (pluginId, revision) => createNodeFs(paths.revision(pluginId, revision)),

    readState: () => store.readState(),
    setPluginEnabled: (pluginId, enabled) =>
      mutex.run(async () => {
        if (enabled) await assertEnableable(context, pluginId);
        await store.updateState((state) => {
          state.disabled = setMembership(state.disabled, pluginId, !enabled);
        });
      }),
    setItemEnabled: (pluginId, itemKey, enabled) =>
      updateState((state) => {
        putList(state.items, pluginId, setMembership(state.items[pluginId], itemKey, !enabled));
      }),
    setConfig: (pluginId, configOptions, values) =>
      mutex.run(async () => {
        const state = await store.readState();
        await applyConfig(pluginId, configOptions, values, state, options.secrets);
        await store.writeState(state);
      }),
    readConfig: async (pluginId, configOptions) =>
      collectConfig(pluginId, configOptions, await store.readState(), options.secrets),

    retain: (runId, snapshot) =>
      mutex.run(async () => {
        const refs = await store.readRefs();
        refs.runs[runId] = snapshot.plugins.map(({ id, revision }) => ({ id, revision }));
        await store.writeRefs(refs);
      }),
    release: (runId) =>
      mutex.run(async () => {
        const refs = await store.readRefs();
        if (runId in refs.runs) {
          delete refs.runs[runId];
          await store.writeRefs(refs);
        }
        await runGarbageCollection(context);
      }),
  };
}
