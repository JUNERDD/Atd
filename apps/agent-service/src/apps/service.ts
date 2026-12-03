import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { pruneDependencyCache } from '@atd/app-kit/node';
import {
  type AppDetail,
  type AppListResponse,
  type AppRuntime,
  type AppVersion,
  type InvalidateFrame,
  type PatchAppGrantsRequest,
} from '@atd/agent-contracts';
import type { CapabilityBroker, CapabilityConsents } from '../capabilities/index.js';
import type { Ledger } from '../ledger.js';
import type { Logger } from '../logging.js';
import { appsMigrationSettled } from '../plugins/apps-migration-gate.js';
import { PluginHost } from '../plugins/host.js';
import { pluginPermissionSource, provideAppPermissions } from '../plugins/permissions.js';
import type { RunnerManager } from '../runner-manager.js';
import type { ServicePaths } from '../storage.js';
import { AppBackendDispatch } from './backend-dispatch.js';
import { AppBackends } from './backend-manager.js';
import type { ReadyInfo } from './backend-process.js';
import { AppDiagnostics } from './diagnostics.js';
import { AppDirectory } from './directory.js';
import { handOverAllGrants, legacyConsents, legacyPermissionView } from './legacy-permissions.js';
import { legacyRuntime } from './legacy-views.js';
import { AppPaths } from './paths.js';
import { AppOverlayStore } from './plugin/overlay-store.js';
import { createPluginAppBackends } from './plugin/runtime-backends.js';
import { toAppVersion } from './plugin-versions.js';
import {
  pluginAppDetail,
  pluginAppSummary,
  pluginGrants,
  pluginRuntime,
  revisionInfo,
  setPluginGrants,
} from './plugin-views.js';
import { toDetail, toSummary, type AppRecord } from './records.js';
import { AppStore } from './store.js';
import { listVersions, recoverVersions } from './versions.js';
import { WidgetPublisher } from './widgets/publisher.js';

export interface AppServiceDeps {
  paths: ServicePaths;
  /** The task ledger and run manager an edit continues or starts the app's task with. */
  ledger: Ledger;
  manager: RunnerManager;
  log: Logger;
  /** The live capability consents: every app's grants are its module consents. */
  capabilityConsents: CapabilityConsents;
  /** The broker that serves every app backend's capability requests as the app's. */
  capabilityBroker: CapabilityBroker;
  /** Sends an invalidate frame to every stream client. */
  notify: (frame: InvalidateFrame) => void;
  /** Aborts loading for a service that stops before the apps migration settled. */
  stopping: AbortSignal;
}

/**
 * The composition root of user apps for one service profile: the legacy records and the overlays
 * of apps that became plugins (`AppDirectory`), diagnostics, one backend port that dispatches per
 * app (backend-dispatch.ts), and the widget publisher. Every app's capability requests go through
 * the capability broker as the app's; an app that has not migrated is authorized by the view its
 * record yields (legacy-permissions.ts), which this service gives authorization while it runs.
 * Routes (routes.ts, runtime-routes.ts) and the agent's `app` tool (tool.ts) reach apps only
 * through it; the tool finds it by data directory (`AppService.for`), since harness extensions
 * are built per session from runner wiring that does not carry it. It loads once the one-time move of apps into plugins settled (C38 §5), so no app is listed as
 * both kinds.
 */
export class AppService {
  private static readonly instances = new Map<string, Promise<AppService>>();

  /** The profile's apps, once the server registered them; rejects when apps failed to load. */
  static for(dataDir: string): Promise<AppService> {
    return (
      AppService.instances.get(dataDir) ??
      Promise.reject(new Error('Apps are not available in this service.'))
    );
  }

  /** Loads the profile's apps once; later calls for the same data directory share the load. */
  static create(deps: AppServiceDeps): Promise<AppService> {
    const existing = AppService.instances.get(deps.paths.root);
    if (existing) return existing;
    const pending = AppService.load(deps);
    pending.catch(() => AppService.instances.delete(deps.paths.root));
    AppService.instances.set(deps.paths.root, pending);
    return pending;
  }

  private static async load(deps: AppServiceDeps): Promise<AppService> {
    await migrationSettled(deps.paths.root, deps.stopping);
    const paths = new AppPaths(deps.paths.root);
    const overlay = await AppOverlayStore.for(paths.dataDir, deps.log);
    // A migrated app's legacy directory stays as its backup (plan T7.8): never listed or swept.
    const store = await AppStore.load(
      paths,
      (message, appId) => deps.log.warn(message, { appId }),
      (appId) => overlay.find(appId) !== undefined,
    );
    await removeLeftovers(paths, store);
    await handOverAllGrants(store, deps.capabilityConsents, deps.log);
    const service = new AppService(deps, paths, store, overlay);
    await service.widgets.load();
    service.pruneDependencies();
    return service;
  }

  readonly directory: AppDirectory;
  readonly diagnostics: AppDiagnostics;
  readonly backends: AppBackendDispatch;
  readonly widgets: WidgetPublisher;
  private readonly unsubscribe: (() => void)[];

  private constructor(
    readonly deps: AppServiceDeps,
    readonly paths: AppPaths,
    readonly store: AppStore,
    readonly overlay: AppOverlayStore,
  ) {
    const { log, notify } = deps;
    this.directory = new AppDirectory({ paths, store, overlay, host: () => this.host() });
    this.diagnostics = new AppDiagnostics({
      diagnostics: (appId) => this.directory.diagnosticsFile(appId),
    });
    const apps = () => notify({ type: 'invalidate', scope: 'apps' });
    this.unsubscribe = [
      store.onChanged(apps),
      // The plugin list shows a migrated app's name and version from its overlay.
      overlay.onChanged(() => {
        apps();
        notify({ type: 'invalidate', scope: 'extensions' });
      }),
      // Every app's grants are module consents, and an unmigrated app's waiting requests are its
      // `consents`; prompts and Settings change both.
      deps.capabilityConsents.onChanged(apps),
      // Migrated apps are not in `store`, so this names only apps the plugin host does not have.
      provideAppPermissions(paths.dataDir, (appId) => {
        const app = store.find(appId);
        return app && legacyPermissionView(app);
      }),
    ];
    const hooks = {
      diagnostics: this.diagnostics,
      log,
      widgetsReady: (appId: string, revision: number, info: ReadyInfo) =>
        void this.widgetsReady(appId, revision, info),
      widgetReload: (appId: string, widgetId: string | undefined) =>
        this.widgets.reload(appId, widgetId),
    };
    this.backends = new AppBackendDispatch({
      directory: this.directory,
      legacy: new AppBackends({
        ...hooks,
        paths,
        store,
        broker: deps.capabilityBroker,
      }),
      plugin: createPluginAppBackends({ ...hooks, dataDir: paths.dataDir, overlay }),
      permissions: pluginPermissionSource(paths.dataDir),
    });
    this.widgets = new WidgetPublisher({
      paths,
      apps: this.directory,
      diagnostics: this.diagnostics,
      log,
      render: (appId, widgetId, family) => this.backends.render(appId, widgetId, family),
      changed: () => notify({ type: 'invalidate', scope: 'widgets' }),
    });
  }

  /** The profile's plugin host, which holds migrated apps' revisions. */
  host(): Promise<PluginHost> {
    return PluginHost.for(this.paths.dataDir, this.deps.log);
  }

  async detail(appId: string): Promise<AppDetail> {
    const entry = this.directory.get(appId);
    if (entry.kind === 'legacy')
      return toDetail(
        entry.app,
        this.waiting(entry.app),
        pluginGrants(this.deps.capabilityConsents, appId),
      );
    const info = await revisionInfo(await this.directory.files(entry.app));
    return pluginAppDetail(entry.app, info, pluginGrants(this.deps.capabilityConsents, appId));
  }

  list(): AppListResponse {
    return {
      revision: this.directory.revision,
      apps: this.directory
        .entries()
        .map((entry) =>
          entry.kind === 'legacy'
            ? toSummary(entry.app, this.waiting(entry.app))
            : pluginAppSummary(entry.app),
        ),
    };
  }

  async rename(appId: string, name: string | undefined): Promise<AppDetail> {
    if (name !== undefined)
      await this.directory.update(appId, (app) => ({
        ...app,
        name,
        updatedAt: new Date().toISOString(),
      }));
    return this.detail(appId);
  }

  /**
   * Sets or forgets the app's module consents, which also answers the requests waiting on the
   * answered ones; a migrated app's view is its plugin's, an unmigrated app's its record's.
   */
  async setGrants(appId: string, patch: PatchAppGrantsRequest['grants']): Promise<AppDetail> {
    this.directory.get(appId);
    const permissions = pluginPermissionSource(this.paths.dataDir);
    await setPluginGrants(this.deps.capabilityConsents, permissions, appId, patch);
    return this.detail(appId);
  }

  /**
   * What the shell's app window loads: the current build's own `web/` directory, which moves when
   * a build replaces the version, with the revision it belongs to, and the window surface that
   * build's own files ask for. A migrated app's window opens even while its plugin is off; its
   * backend calls then fail with a message that says so (backend-dispatch.ts).
   */
  async runtime(appId: string): Promise<AppRuntime> {
    const entry = this.directory.get(appId);
    if (entry.kind === 'legacy') return legacyRuntime(this.paths, entry.app);
    const files = await this.directory.files(entry.app);
    return pluginRuntime(this.paths.dataDir, entry.app, files);
  }

  /** The kept versions, newest first. */
  async versions(appId: string): Promise<AppVersion[]> {
    const entry = this.directory.get(appId);
    return entry.kind === 'plugin'
      ? entry.app.versions.map(toAppVersion)
      : listVersions(this.paths, appId);
  }

  /** The current build's `icon.svg`, which may not exist. */
  async iconFile(appId: string): Promise<string> {
    return path.join(await this.directory.buildDir(this.directory.get(appId)), 'icon.svg');
  }

  /**
   * Keeps the npm dependency cache within its limits, in the background: at load and after a
   * build installed packages. Trees in use stay; a failure is only logged, since every version
   * can rebuild its tree from the lockfile it keeps.
   */
  pruneDependencies(): void {
    pruneDependencyCache(this.paths.depsCacheDir).then(
      (result) => {
        if (result.removedTrees > 0 || result.removedNpmCache)
          this.deps.log.info('Pruned the app dependency cache.', { ...result });
      },
      (error: unknown) =>
        this.deps.log.warn('The app dependency cache was not pruned.', { error: String(error) }),
    );
  }

  /**
   * Stops backends and timers for the stopping service. Waiting requests stay in the consent
   * ledger until they expire, as every plugin's do. A service started again on the same data
   * directory in this process loads the apps anew.
   */
  async close(): Promise<void> {
    AppService.instances.delete(this.paths.dataDir);
    for (const stop of this.unsubscribe) stop();
    this.widgets.stop();
    await this.backends.stopAll();
  }

  /** An unmigrated app's waiting requests, as the task panel shows them. */
  private waiting(app: AppRecord) {
    return legacyConsents(app, this.deps.capabilityConsents.pending(app.id));
  }

  /**
   * The backend of build `revision` reported ready: its widget declarations become the app's when
   * that is still the current build; the widget catalog changes with them.
   */
  private async widgetsReady(appId: string, revision: number, info: ReadyInfo): Promise<void> {
    const app = this.directory.find(appId);
    if (!app || app.revision !== revision) return;
    const same =
      app.widgetsRevision === revision &&
      JSON.stringify(app.widgets) === JSON.stringify(info.widgets);
    if (!same) {
      await this.directory
        .update(appId, (draft) => ({ ...draft, widgets: info.widgets, widgetsRevision: revision }))
        .catch((error: unknown) =>
          this.deps.log.warn('App widgets were not recorded.', { appId, error: String(error) }),
        );
      this.deps.notify({ type: 'invalidate', scope: 'widgets' });
    }
    this.widgets.ready(appId, revision, info);
  }
}

/**
 * Waits for the apps migration of `dataDir` (it never rejects), or rejects once the service
 * stops first, so a stopping service never waits on a pass that may not end.
 */
async function migrationSettled(dataDir: string, stopping: AbortSignal): Promise<void> {
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(new Error('The service stopped before apps were loaded.'));
  if (stopping.aborted) abort();
  else stopping.addEventListener('abort', abort, { once: true });
  try {
    await Promise.race([appsMigrationSettled(dataDir), stopped.promise]);
  } finally {
    stopping.removeEventListener('abort', abort);
  }
}

/**
 * Build scratch a crash or a killed service left behind, and each legacy app's versions put back
 * in line with its record (versions.ts `recoverVersions`). Migrated apps are not in `store`.
 */
async function removeLeftovers(paths: AppPaths, store: AppStore): Promise<void> {
  for (const name of await readdir(paths.workDir).catch(() => []))
    if (name.startsWith('build-') || name.startsWith('draft-'))
      await rm(path.join(paths.workDir, name), { recursive: true, force: true });
  for (const app of store.list()) await recoverVersions(paths, app);
}
