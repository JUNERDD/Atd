import type { FastifyInstance } from 'fastify';
import type {
  PluginRuntimeStatus,
  RuntimeEvent,
  RuntimeShutdownReason,
} from '@atd/agent-contracts';
import type { CapabilityBroker } from '../../capabilities/broker.js';
import type { CapabilityConsents } from '../../capabilities/consents.js';
import { invalidateOffRoute } from '../../invalidate.js';
import type { Logger } from '../../logging.js';
import { retainPluginRevisions } from '../host.js';
import { changesPlugins } from '../interaction-routes.js';
import { onPluginLifecycle } from '../lifecycle-events.js';
import { RuntimeActivation } from './activation.js';
import type { RuntimeLease } from './instance.js';
import { RuntimeManager, type RuntimeListener } from './manager.js';
import type { RuntimeReporter } from './reporters.js';
import { registerRuntimeRoutes, restartRuntime } from './routes.js';
import { runtimeStatus } from './status.js';

export { RuntimeFailure } from './errors.js';
export type { RuntimeLease } from './instance.js';
export type { RuntimeListener } from './manager.js';
export type {
  RuntimeExit,
  RuntimeHookMode,
  RuntimePublication,
  RuntimeWidgetFamily,
} from './process.js';
export type { RuntimeLogLevel, RuntimeReporter } from './reporters.js';
export type { RequestOptions as RuntimeRequestOptions } from './requests.js';

/** Runtime status changes within this window reach the renderer as one `extensions` frame. */
const STATUS_COALESCE_MS = 1000;

export interface PluginRuntimesDeps {
  dataDir: string;
  broker: CapabilityBroker;
  /** The `net` grants that let a user app's backend run online (sandbox.ts, C39). */
  consents: Pick<CapabilityConsents, 'find' | 'onChanged'>;
  log: Logger;
}

/** What a consumer runs on: the plugin, and the revision its run froze (current when absent). */
export interface RuntimeUse {
  pluginId: string;
  revision?: string;
}

/**
 * The plugin runtimes of the service's profile (plan T3), for the service and the nodes that
 * run plugin code: hooks and tools (T4) and commands, triggers, views and dev mode (T3-B).
 */
export interface PluginRuntimes {
  /**
   * A lease on the runtime: starts it when needed and keeps it running until `release`. Rejects
   * with `RuntimeFailure` (`runtime_blocked`, `runtime_failed`, `runtime_unavailable`,
   * `runtime_registry_mismatch`, `trust_required`).
   */
  acquire(use: RuntimeUse): Promise<RuntimeLease>;
  /** Receives what the plugin's runtimes publish; keeps a running one alive while subscribed. */
  subscribe(pluginId: string, listener: RuntimeListener): () => void;
  /** Pushes a settings, language or surface event to the plugin's ready runtimes. */
  push(pluginId: string, event: RuntimeEvent): void;
  /**
   * Stops every process of the plugin and closes its failure circuit: the next use starts it
   * again (a user app's backend after a build, a data reset or a removal).
   */
  stop(pluginId: string, reason: RuntimeShutdownReason): Promise<void>;
  /**
   * Restarts the plugin's runtime as `POST /v1/plugins/:id/runtime/restart` does (a resident the
   * user stopped starts again) and answers its status. Rejects with `LedgerNotFound` when the
   * plugin declares no runtime.
   */
  restart(pluginId: string): Promise<PluginRuntimeStatus>;
  /** The plugin's runtime status, or null when it declares no runtime. */
  status(pluginId: string): Promise<PluginRuntimeStatus | null>;
  /**
   * Makes `reporter` hear the plugin's processes (readiness, output, widget reloads, exits)
   * instead of the service log; answers the detach.
   */
  report(pluginId: string, reporter: RuntimeReporter): () => void;
  /**
   * A run that may use plugins starts (task-runner.ts): warms meanwhile the runtimes that ask for
   * it (`onRun`) or that its hooks and tools may wait on (activation.ts).
   */
  onRun(runId: string): void;
  /** The run ended, however it ended. */
  endRun(runId: string): void;
  /** Follows a plugin change no lifecycle event announces (install, update, grant, publish). */
  refresh(pluginId?: string): Promise<void>;
  /** Revisions with a process, for plugin-kit's revision collection. */
  revisionsInUse(): { id: string; revision: string }[];
  /** Routes, the lifecycle, and starting residents once the service listens (`onListen`). */
  serve(app: FastifyInstance): void;
}

/** The runtimes of each profile whose service runs, by data directory (`pluginRuntimesFor`). */
const profiles = new Map<string, PluginRuntimes>();

/**
 * The plugin runtimes of the profile at `dataDir` while its service runs: from their creation to
 * the server's close. A user app that became a plugin runs its backend on them
 * (apps/plugin/runtime-backends.ts), created by the apps feature, which the service composes
 * apart from the plugin services.
 */
export function pluginRuntimesFor(dataDir: string): PluginRuntimes | undefined {
  return profiles.get(dataDir);
}

export function createPluginRuntimes(deps: PluginRuntimesDeps): PluginRuntimes {
  const manager = new RuntimeManager(deps);
  const activation = new RuntimeActivation(manager, deps.log);
  const runtimes: PluginRuntimes = {
    acquire: ({ pluginId, revision }) => manager.acquire(pluginId, revision),
    subscribe: (pluginId, listener) => manager.subscribe(pluginId, listener),
    push: (pluginId, event) => manager.push(pluginId, event),
    async stop(pluginId, reason) {
      await manager.stop(pluginId, reason);
      manager.reset(pluginId);
    },
    restart: (pluginId) => restartRuntime(manager, activation, pluginId),
    async status(pluginId) {
      await manager.specs.read();
      const spec = manager.specs.currentOf(pluginId);
      return spec ? runtimeStatus(manager, spec) : null;
    },
    report: (pluginId, reporter) => manager.report(pluginId, reporter),
    onRun: (runId) => activation.onRun(runId),
    endRun: (runId) => activation.endRun(runId),
    refresh: (pluginId) => activation.sync(pluginId),
    revisionsInUse: () => manager.revisionsInUse(),
    serve(app) {
      registerRuntimeRoutes(app, manager, activation);
      const stopRetaining = retainPluginRevisions(deps.dataDir, () => manager.revisionsInUse());
      const stopLifecycle = onPluginLifecycle(deps.dataDir, (event) => activation.lifecycle(event));
      let pending: NodeJS.Timeout | undefined;
      const stopStatus = manager.onStatus(() => {
        pending ??= setTimeout(() => {
          pending = undefined;
          invalidateOffRoute(app, { type: 'invalidate', scope: 'extensions' });
        }, STATUS_COALESCE_MS);
      });
      // Item switches and settings writes announce no lifecycle event (the plugin's switch, the
      // resident grant, installs and updates do); every successful plugin write is followed, as
      // invalidate.ts follows it for clients, except interactions that change no plugin.
      app.addHook('onResponse', async (request, reply) => {
        if (reply.statusCode >= 400) return;
        if (changesPlugins(request.method, request.routeOptions.url ?? '')) void activation.sync();
      });
      // Residents start again after a service restart once the service is reachable.
      app.addHook('onListen', async () => {
        void activation.sync();
      });
      app.addHook('onClose', async () => {
        if (profiles.get(deps.dataDir) === runtimes) profiles.delete(deps.dataDir);
        stopLifecycle();
        stopRetaining();
        stopStatus();
        clearTimeout(pending);
        await manager.close();
      });
    },
  };
  profiles.set(deps.dataDir, runtimes);
  return runtimes;
}
