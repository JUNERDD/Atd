import path from 'node:path';
import type { PluginHost } from '../plugins/host.js';
import { appNotFound } from './errors.js';
import type { AppPaths } from './paths.js';
import type { AppOverlay, AppOverlayVersion } from './plugin/overlay-records.js';
import type { AppOverlayStore } from './plugin/overlay-store.js';
import { appRevisionFiles, type AppRevisionFiles } from './plugin/revision.js';
import type { AppRecord } from './records.js';
import type { AppStore } from './store.js';
import { currentBuild } from './versions.js';

/**
 * One app with where it lives (C38 §8): a `plugin` app has become a plugin and keeps its overlay
 * (apps/plugin/overlay-store.ts); a `legacy` one has not migrated and is served by the legacy app
 * code until T7.8.
 */
export type AppEntry = { kind: 'legacy'; app: AppRecord } | { kind: 'plugin'; app: AppOverlay };

/** What both kinds of app record hold alike, which lists, widgets and renames read and write. */
export type AppBase = Pick<
  AppOverlay,
  | 'id'
  | 'name'
  | 'description'
  | 'accentColor'
  | 'sourceTaskId'
  | 'currentVersion'
  | 'revision'
  | 'widgets'
  | 'widgetsRevision'
  | 'createdAt'
  | 'updatedAt'
>;

export interface AppDirectoryDeps {
  paths: AppPaths;
  /** The legacy records, which never hold an app that has an overlay (AppService.load). */
  store: AppStore;
  overlay: AppOverlayStore;
  host: () => Promise<PluginHost>;
}

/** The overlay version a migrated app's current version names; the store guarantees it is kept. */
export function currentVersionOf(app: AppOverlay): AppOverlayVersion {
  const version = app.versions.find(({ n }) => n === app.currentVersion);
  if (!version) throw new Error(`Version ${app.currentVersion} of ${app.id} is not recorded.`);
  return version;
}

/**
 * Every app of a profile, whichever kind (C38 §8): the one place that picks the legacy records or
 * the overlay for an app id, so routes, the agent's tool, widgets and the backends dispatch alike.
 * An id has an overlay or a legacy record, never both: the legacy store skips migrated apps.
 */
export class AppDirectory {
  constructor(private readonly deps: AppDirectoryDeps) {}

  entry(appId: string): AppEntry | undefined {
    const plugin = this.deps.overlay.find(appId);
    if (plugin) return { kind: 'plugin', app: plugin };
    const legacy = this.deps.store.find(appId);
    return legacy && { kind: 'legacy', app: legacy };
  }

  /** The app's entry; `app_not_found` for an id neither kind holds. */
  get(appId: string): AppEntry {
    const entry = this.entry(appId);
    if (!entry) throw appNotFound(appId);
    return entry;
  }

  /** Every app, most recently updated first. */
  entries(): AppEntry[] {
    const all: AppEntry[] = [
      ...this.deps.overlay.list().map((app) => ({ kind: 'plugin' as const, app })),
      ...this.deps.store.list().map((app) => ({ kind: 'legacy' as const, app })),
    ];
    return all.sort((a, b) => b.app.updatedAt.localeCompare(a.app.updatedAt));
  }

  list(): AppBase[] {
    return this.entries().map(({ app }) => app);
  }

  find(appId: string): AppBase | undefined {
    return this.entry(appId)?.app;
  }

  /** The app a task's builds publish to: the one the task created or was handed by an edit. */
  bySourceTask(taskId: string): AppEntry | undefined {
    const plugin = this.deps.overlay.bySourceTask(taskId);
    if (plugin) return { kind: 'plugin', app: plugin };
    const legacy = this.deps.store.bySourceTask(taskId);
    return legacy && { kind: 'legacy', app: legacy };
  }

  /** The list revision: both stores only grow theirs, so their sum grows with every change. */
  get revision(): number {
    return this.deps.store.revision + this.deps.overlay.revision;
  }

  /** Calls `listener` after every landed change of either kind; answers the unsubscribe. */
  onChanged(listener: () => void): () => void {
    const stops = [this.deps.store.onChanged(listener), this.deps.overlay.onChanged(listener)];
    return () => {
      for (const stop of stops) stop();
    };
  }

  /**
   * Writes a change both kinds of record take alike (a rename, a new source task, reported
   * widgets) to whichever store holds the app.
   */
  async update(appId: string, change: <T extends AppBase>(app: T) => T): Promise<void> {
    const apply = <T extends AppBase>(draft: T | null): T => {
      if (!draft) throw appNotFound(appId);
      return change(draft);
    };
    if (this.get(appId).kind === 'plugin') await this.deps.overlay.change(appId, apply);
    else await this.deps.store.change(appId, apply);
  }

  diagnosticsFile(appId: string): string {
    return this.deps.overlay.find(appId)
      ? this.deps.overlay.paths.diagnostics(appId)
      : this.deps.paths.diagnostics(appId);
  }

  widgetsDir(appId: string): string {
    return this.deps.overlay.find(appId)
      ? this.deps.overlay.paths.widgets(appId)
      : this.deps.paths.widgets(appId);
  }

  /** The files of a migrated app's current version (its plugin revision). */
  async files(app: AppOverlay): Promise<AppRevisionFiles> {
    return appRevisionFiles(await this.deps.host(), app.id, currentVersionOf(app).revision);
  }

  /**
   * The directory of the app's current build: the legacy build directory, or the plugin revision
   * directory, both laid out alike (`web/`, `server/`, `source/`, `icon.svg`, `deps/`).
   */
  async buildDir(entry: AppEntry): Promise<string> {
    return entry.kind === 'plugin'
      ? (await this.files(entry.app)).dir
      : currentBuild(this.deps.paths, entry.app);
  }

  /** The `web/` directory of the app's current build, which widget images resolve against. */
  async webDir(appId: string): Promise<string> {
    return path.join(await this.buildDir(this.get(appId)), 'web');
  }
}
