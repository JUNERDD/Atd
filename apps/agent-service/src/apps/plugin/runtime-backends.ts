import { stat } from 'node:fs/promises';
import { isLegacyAppId, type RuntimeShutdownReason, type WidgetFamily } from '@atd/agent-contracts';
import type { Logger } from '../../logging.js';
import { PluginHost } from '../../plugins/host.js';
import { provideDisplayNames } from '../../plugins/permissions.js';
import {
  pluginRuntimesFor,
  RuntimeFailure,
  type PluginRuntimes,
  type RuntimeLease,
} from '../../plugins/runtime/index.js';
import { API_TIMEOUT_MS } from '../backend-manager.js';
import type { ReadyInfo } from '../backend-process.js';
import type { AppDiagnostics } from '../diagnostics.js';
import { appFailure, backendUnavailable } from '../errors.js';
import type { AppBackendPort } from './backend-port.js';
import type { AppOverlayStore } from './overlay-store.js';
import { appRevisionFiles } from './revision.js';
import { appBackendReporter } from './runtime-reporter.js';

/**
 * What the backends of migrated apps need from the app service (C38 §7). The same widget and
 * diagnostics hooks as the legacy `BackendManagerDeps`; `revision` is the overlay's build
 * revision of the app's current version.
 */
export interface PluginAppBackendDeps {
  dataDir: string;
  log: Logger;
  overlay: AppOverlayStore;
  diagnostics: Pick<AppDiagnostics, 'append'>;
  widgetsReady: (appId: string, revision: number, info: ReadyInfo) => void;
  widgetReload: (appId: string, widgetId: string | undefined) => void;
}

/** How long one widget render may take, as with the legacy backends. */
const WIDGET_RENDER_TIMEOUT_MS = 30_000;

/**
 * The runtime manager's own failures (plugins/runtime/errors.ts): whatever the reason, the
 * backend cannot run now, which an app's page reads as `app_backend_unavailable`.
 */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  'runtime_unavailable',
  'runtime_blocked',
  'runtime_failed',
  'runtime_registry_mismatch',
  'runtime_limits',
  'trust_required',
]);

/**
 * A runtime failure in the codes the apps feature answers with (`AppFailure`); the backend's own
 * codes and the IPC ones (`cancelled`, `timeout`, `payload_too_large`…) keep theirs.
 */
function toAppFailure(error: unknown): unknown {
  if (!(error instanceof RuntimeFailure)) return error;
  return UNAVAILABLE_CODES.has(error.code)
    ? backendUnavailable(error.message)
    : appFailure(error.code, error.message);
}

/**
 * The backends of apps that became plugins (C38 §7), run by the plugin runtime manager of the
 * profile: one process per revision in use, the current version's revision for every use, kept
 * running while used or subscribed and for the manager's idle grace after. A sandboxed backend
 * is offline unless the app's migration grant for any host stands (C39, plugins/runtime/
 * sandbox.ts). Its capability requests reach the broker as the plugin's, answered in the App
 * SDK's codes (plugins/runtime/wire-errors.ts). Its processes report to the app's diagnostics and
 * widgets from the app's first use (runtime-reporter.ts), and while this port is open the
 * plugin's prompts, authorization view and runtime status name it by the app's name.
 */
class PluginAppBackends implements AppBackendPort {
  /** Apps whose processes report to them, with the detach. */
  private readonly reporting = new Map<string, () => void>();
  private readonly withdrawNames: () => void;
  private closed = false;

  constructor(private readonly deps: PluginAppBackendDeps) {
    this.withdrawNames = provideDisplayNames(deps.dataDir, (pluginId) =>
      isLegacyAppId(pluginId) ? deps.overlay.find(pluginId)?.name : undefined,
    );
  }

  async ensure(appId: string): Promise<void> {
    (await this.acquire(appId)).release();
  }

  async call(
    appId: string,
    name: string,
    input: unknown,
    options: { signal?: AbortSignal; onChunk?: (data: unknown) => void },
  ): Promise<unknown> {
    const lease = await this.acquire(appId);
    try {
      return await lease.call({ kind: 'api', name }, input, {
        ...options,
        ...(options.onChunk ? {} : { timeoutMs: API_TIMEOUT_MS }),
      });
    } catch (error) {
      throw toAppFailure(error);
    } finally {
      lease.release();
    }
  }

  async render(appId: string, widgetId: string, family: WidgetFamily): Promise<unknown> {
    const lease = await this.acquire(appId);
    try {
      return await lease.widget(widgetId, family, AbortSignal.timeout(WIDGET_RENDER_TIMEOUT_MS));
    } catch (error) {
      throw toAppFailure(error);
    } finally {
      lease.release();
    }
  }

  /** Stops every process of the app's backend and closes its failure circuit. */
  async stop(appId: string, reason: RuntimeShutdownReason = 'restart'): Promise<void> {
    await pluginRuntimesFor(this.deps.dataDir)?.stop(appId, reason);
  }

  async forget(appId: string): Promise<void> {
    await this.stop(appId, 'removed');
    this.reporting.get(appId)?.();
    this.reporting.delete(appId);
  }

  async stopAll(): Promise<void> {
    this.closed = true;
    const apps = [...this.reporting.keys()];
    await Promise.allSettled(apps.map((appId) => this.stop(appId, 'service')));
    for (const detach of this.reporting.values()) detach();
    this.reporting.clear();
    this.withdrawNames();
  }

  /**
   * Events of every process of the app. While subscribed, a running backend of the current
   * version keeps running (it is not started for this); without plugin runtimes (a stopping
   * service) nothing publishes.
   */
  subscribe(appId: string, listener: (channel: string, data: unknown) => void): () => void {
    const runtimes = pluginRuntimesFor(this.deps.dataDir);
    if (!runtimes) return () => undefined;
    return runtimes.subscribe(appId, (publication) => {
      if (publication.kind === 'event') listener(publication.channel, publication.data);
    });
  }

  /** A lease on the backend of the app's current version, started when needed. */
  private async acquire(appId: string): Promise<RuntimeLease> {
    if (this.closed) throw backendUnavailable('The service is stopping.');
    const runtimes = pluginRuntimesFor(this.deps.dataDir);
    if (!runtimes) throw backendUnavailable('Plugin runtimes are not running.');
    const revision = this.currentRevision(appId);
    this.attach(appId, runtimes);
    try {
      return await runtimes.acquire({ pluginId: appId, revision });
    } catch (error) {
      if (
        error instanceof RuntimeFailure &&
        error.code === 'runtime_blocked' &&
        !(await this.hasBackend(appId, revision))
      )
        throw backendUnavailable('This version of the app has no backend.');
      throw toAppFailure(error);
    }
  }

  /**
   * The plugin revision of the app's current version (`app_not_found` for an unknown app). Every
   * use names it, so a call never reaches a revision the overlay does not call current.
   */
  private currentRevision(appId: string): string {
    const app = this.deps.overlay.get(appId);
    const current = app.versions.find((version) => version.n === app.currentVersion);
    if (!current)
      throw backendUnavailable(`Version ${app.currentVersion} of ${appId} is not recorded.`);
    return current.revision;
  }

  /** Whether the revision has the backend entry (its plugin then declares the runtime). */
  private async hasBackend(appId: string, revision: string): Promise<boolean> {
    const host = await PluginHost.for(this.deps.dataDir, this.deps.log);
    const entry = await stat(appRevisionFiles(host, appId, revision).server).catch(() => null);
    return entry?.isFile() ?? false;
  }

  /** Makes the app's processes report to the app, from its first use until it is forgotten. */
  private attach(appId: string, runtimes: PluginRuntimes): void {
    if (this.reporting.has(appId)) return;
    this.reporting.set(appId, runtimes.report(appId, appBackendReporter(this.deps, appId)));
  }
}

/**
 * The backends of apps that became plugins, on the plugin runtimes of `deps.dataDir`
 * (`pluginRuntimesFor`), which the plugin services create before the app service composes this.
 */
export function createPluginAppBackends(deps: PluginAppBackendDeps): AppBackendPort {
  return new PluginAppBackends(deps);
}
