import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { APP_ID_PATTERN, APP_MAX_VERSIONS, parse } from '@atd/agent-contracts';
import type { RevisionRef } from '@atd/plugin-kit/node';
import { isErrnoCode } from '../../config-lock.js';
import { atomicWrite } from '../../config.js';
import type { Logger } from '../../logging.js';
import { retainPluginRevisions } from '../../plugins/host.js';
import { appNotFound } from '../errors.js';
import {
  AppOverlayIndexSchema,
  AppOverlayPaths,
  AppOverlaySchema,
  type AppOverlay,
} from './overlay-records.js';

const APP_ID = new RegExp(APP_ID_PATTERN);

/**
 * The record as stored: its versions newest first and pruned to `APP_MAX_VERSIONS`, the current
 * one always kept. Throws when the record names a version it does not keep or keeps one twice.
 */
function normalized(record: AppOverlay): AppOverlay {
  const versions = [...record.versions].sort((a, b) => b.n - a.n);
  if (new Set(versions.map(({ n }) => n)).size !== versions.length)
    throw new Error(`An app version of ${record.id} is recorded twice.`);
  const current = versions.find(({ n }) => n === record.currentVersion);
  if (!current)
    throw new Error(`Version ${record.currentVersion} of ${record.id} is not recorded.`);
  const others = versions.filter((version) => version !== current);
  const kept = [current, ...others.slice(0, APP_MAX_VERSIONS - 1)].sort((a, b) => b.n - a.n);
  return parse(AppOverlaySchema, { ...record, versions: kept });
}

/**
 * The app overlays of one profile (overlay-records.ts), modeled on the legacy `AppStore`: the sole
 * writer of `<appId>/app.json` and `index.json`. Mutations are serialized; each writes the app
 * file, then the index with the next list revision, then tells `onChanged` listeners, which the
 * apps composition root turns into the `apps` invalidate as it does for `AppStore`. Diagnostics
 * and widget snapshots under an app's directory are written by their own modules.
 *
 * One store per profile (`for`), shared by the migration, the apps routes and the plugin list.
 * While it is open it retains every plugin revision its versions name from plugin-kit's
 * collection, so each kept version can be reverted to or restored.
 */
export class AppOverlayStore {
  private static readonly stores = new Map<string, Promise<AppOverlayStore>>();

  private chain: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private release: () => void = () => undefined;

  private constructor(
    readonly paths: AppOverlayPaths,
    private revisionValue: number,
    private readonly records: Map<string, AppOverlay>,
  ) {}

  /** The profile's store, loaded once; a failed load is retried by the next call. */
  static for(dataDir: string, log: Logger): Promise<AppOverlayStore> {
    const existing = AppOverlayStore.stores.get(dataDir);
    if (existing) return existing;
    const pending = AppOverlayStore.load(new AppOverlayPaths(dataDir), log).then((store) => {
      store.release = retainPluginRevisions(dataDir, () => store.revisionsInUse());
      return store;
    });
    void pending.catch(() => AppOverlayStore.stores.delete(dataDir));
    AppOverlayStore.stores.set(dataDir, pending);
    return pending;
  }

  /**
   * Settles the profile's store for a stopping service: lets the change in progress land, then
   * stops retaining revisions. The next `for` loads it anew from disk.
   */
  static async closeFor(dataDir: string): Promise<void> {
    const pending = AppOverlayStore.stores.get(dataDir);
    AppOverlayStore.stores.delete(dataDir);
    const store = await pending?.catch(() => undefined);
    if (!store) return;
    await store.chain;
    store.release();
    store.listeners.clear();
  }

  /** Loads every readable `app.json`; an unreadable one is skipped and left on disk. */
  private static async load(paths: AppOverlayPaths, log: Logger): Promise<AppOverlayStore> {
    const warn = (message: string, appId?: string) =>
      log.warn(message, appId === undefined ? {} : { appId });
    let revision = 0;
    try {
      revision = parse(
        AppOverlayIndexSchema,
        JSON.parse(await readFile(paths.indexFile, 'utf8')),
      ).revision;
    } catch (error) {
      if (!isErrnoCode(error, 'ENOENT'))
        warn('The app overlay index could not be read; it is rewritten on the next change.');
    }
    const records = new Map<string, AppOverlay>();
    const entries = await readdir(paths.root, { withFileTypes: true }).catch((error: unknown) => {
      if (isErrnoCode(error, 'ENOENT')) return [];
      throw error;
    });
    for (const entry of entries) {
      if (!entry.isDirectory() || !APP_ID.test(entry.name)) continue;
      try {
        const record = normalized(
          parse(AppOverlaySchema, JSON.parse(await readFile(paths.appFile(entry.name), 'utf8'))),
        );
        if (record.id === entry.name) records.set(record.id, record);
      } catch {
        warn('An app overlay could not be read; the app is hidden and its files kept.', entry.name);
      }
    }
    return new AppOverlayStore(paths, revision, records);
  }

  /** The list revision: one more for every landed change. */
  get revision(): number {
    return this.revisionValue;
  }

  /** Calls `listener` after every landed change; answers the unsubscribe. */
  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Every app, most recently updated first. */
  list(): AppOverlay[] {
    return [...this.records.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((record) => structuredClone(record));
  }

  get(appId: string): AppOverlay {
    const record = this.find(appId);
    if (!record) throw appNotFound(appId);
    return record;
  }

  find(appId: string): AppOverlay | undefined {
    const record = this.records.get(appId);
    return record && structuredClone(record);
  }

  /** The app a task's builds publish to: the one the task created or was handed by an edit. */
  bySourceTask(taskId: string): AppOverlay | undefined {
    return this.list().find((record) => record.sourceTaskId === taskId);
  }

  /**
   * Serializes one change of an app. `update` gets a draft (null for an app without an overlay)
   * and returns the record to store, which is pruned to `APP_MAX_VERSIONS` (never its current
   * version) before it is written. It may publish a revision first: it runs in the same turn as
   * the write, so no other change interleaves between the revision and the record that names it.
   */
  change(
    appId: string,
    update: (draft: AppOverlay | null) => AppOverlay | Promise<AppOverlay>,
  ): Promise<AppOverlay> {
    return this.serialized(async () => {
      const current = this.records.get(appId);
      const next = normalized(await update(current ? structuredClone(current) : null));
      if (next.id !== appId) throw new Error('An app overlay cannot change its id.');
      await mkdir(this.paths.app(appId), { recursive: true });
      await atomicWrite(this.paths.appFile(appId), next);
      this.records.set(appId, next);
      await this.publish();
      return structuredClone(next);
    });
  }

  /** Removes the app's overlay with its diagnostics and widget snapshots. */
  remove(appId: string): Promise<void> {
    return this.serialized(async () => {
      if (!this.records.has(appId)) throw appNotFound(appId);
      this.records.delete(appId);
      await this.publish();
      await rm(this.paths.app(appId), { recursive: true, force: true });
    });
  }

  /** Tells listeners about a change that lives outside the records. */
  announce(): void {
    for (const listener of this.listeners) listener();
  }

  /** Every plugin revision a kept version names. */
  revisionsInUse(): RevisionRef[] {
    return [...this.records.values()].flatMap((record) =>
      record.versions.map(({ revision }) => ({ id: record.id, revision })),
    );
  }

  private async publish(): Promise<void> {
    this.revisionValue += 1;
    await mkdir(this.paths.root, { recursive: true });
    await atomicWrite(this.paths.indexFile, {
      version: 1,
      revision: this.revisionValue,
      apps: this.list().map(({ id, name, currentVersion, updatedAt }) => ({
        id,
        name,
        currentVersion,
        updatedAt,
      })),
    });
    this.announce();
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.chain.then(operation);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
