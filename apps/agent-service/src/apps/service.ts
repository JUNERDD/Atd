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
import type { CapabilityConsents } from '../capabilities/index.js';
import type { EventLog } from '../event-log.js';
import type { Ledger } from '../ledger.js';
import type { Logger } from '../logging.js';
import type { McpAuthority } from '../mcp/index.js';
import { appsMigrationSettled } from '../plugins/apps-migration-gate.js';
import { PluginHost } from '../plugins/host.js';
import { pluginPermissionSource } from '../plugins/permissions.js';
import type { RunnerManager } from '../runner-manager.js';
import type { ServicePaths } from '../storage.js';
import { AppBackendDispatch } from './backend-dispatch.js';
import { AppBackends } from './backend-manager.js';
import type { ReadyInfo } from './backend-process.js';
import { CapabilityBroker } from './capabilities/broker.js';
import { AppConsents } from './consents.js';
import { AppDiagnostics } from './diagnostics.js';
import { AppDirectory } from './directory.js';
import { legacyRuntime, setLegacyGrants } from './legacy-views.js';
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
import { toDetail, toSummary } from './records.js';
import { AppStore } from './store.js';
import { listVersions, recoverVersions } from './versions.js';
import { WidgetPublisher } from './widgets/publisher.js';

export interface AppServiceDeps {
  paths: ServicePaths;
  ledger: Ledger;
  manager: RunnerManager;
  events: EventLog;
  log: Logger;
  mcp: () => Promise<McpAuthority>;
  /** The live capability consents: a migrated app's grants are its plugin's module consents. */
  capabilityConsents: CapabilityConsents;
  /** Sends an invalidate frame to every stream client. */
  notify: (frame: InvalidateFrame) => void;
  /** Aborts loading for a service that stops before the apps migration settled. */
  stopping: AbortSignal;
}

/**
 * The composition root of user apps for one service profile: the legacy records and the overlays
 * of apps that became plugins (`AppDirectory`), diagnostics, the legacy pending consents, one
 * backend port that dispatches per app (backend-dispatch.ts), the legacy capability broker, and
 * the widget publisher. Routes (routes.ts, runtime-routes.ts) and the agent's `app` tool
 * (tool.ts) reach apps only through it; the tool finds it by data directory (`AppService.for`),
 * since harness extensions are built per session from runner wiring that does not carry it.
 * It loads once the one-time move of apps into plugins settled (C38 §5), so no app is listed as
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
    // A migrated app's legacy directory is its backup until T7.8: never listed, never swept.
    const store = await AppStore.load(
      paths,
      (message, appId) => deps.log.warn(message, { appId }),
      (appId) => overlay.find(appId) !== undefined,
    );
    await removeLeftovers(paths, store);
    const service = new AppService(deps, paths, store, overlay);
    await service.widgets.load();
    service.pruneDependencies();
    return service;
  }

  readonly directory: AppDirectory;
  readonly diagnostics: AppDiagnostics;
  /** The legacy apps' pending consents; a migrated app's prompts are capability prompts. */
  readonly consents: AppConsents;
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
      // A migrated app's grants are module consents, which prompts and Settings change too.
      deps.capabilityConsents.onChanged(apps),
    ];
    this.consents = new AppConsents(() => store.announce());
    const broker = new CapabilityBroker({
      paths: deps.paths,
      ledger: deps.ledger,
      manager: deps.manager,
      events: deps.events,
      store,
      consents: this.consents,
      mcp: deps.mcp,
      log,
    });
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
        capability: (appId, request, reply, signal) => broker.handle(appId, request, reply, signal),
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
    if (entry.kind === 'legacy') return toDetail(entry.app, this.consents.list(appId));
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
            ? toSummary(entry.app, this.consents.list(entry.app.id))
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
   * Sets or forgets consents, then settles the requests waiting on the answered ones: a legacy
   * app's in its record, a migrated app's as its plugin's module consents.
   */
  async setGrants(appId: string, patch: PatchAppGrantsRequest['grants']): Promise<AppDetail> {
    if (this.directory.get(appId).kind === 'legacy')
      await setLegacyGrants(this.store, this.consents, appId, patch);
    else {
      const permissions = pluginPermissionSource(this.paths.dataDir);
      await setPluginGrants(this.deps.capabilityConsents, permissions, appId, patch);
    }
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
   * Stops backends and timers for the stopping service; pending consents are denied. A service
   * started again on the same data directory in this process loads the apps anew.
   */
  async close(): Promise<void> {
    AppService.instances.delete(this.paths.dataDir);
    for (const stop of this.unsubscribe) stop();
    this.widgets.stop();
    for (const app of this.store.list()) this.consents.forget(app.id);
    await this.backends.stopAll();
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
