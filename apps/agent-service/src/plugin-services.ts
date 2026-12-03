import type { FastifyInstance } from 'fastify';
import { errorMessage, type RuntimeEvent } from '@atd/agent-contracts';
import type { CapabilityLayer } from './capabilities/index.js';
import { agentModule } from './capabilities/modules/agent-module.js';
import type { AgentRunDeps } from './capabilities/modules/agent.js';
import { netModule } from './capabilities/modules/net.js';
import type { PluginNotices } from './capabilities/modules/notifications.js';
import type { ShellPresenter } from './capabilities/shell-present.js';
import { resourcesModule } from './capabilities/modules/resources.js';
import { StatusItems } from './capabilities/modules/status.js';
import { invalidateOffRoute } from './invalidate.js';
import type { Logger } from './logging.js';
import { serveContributions } from './plugins/contributions/routes.js';
import { statusDefaults } from './plugins/contributions/status-defaults.js';
import { serveSurfaces } from './plugins/surfaces/index.js';
import { PluginDevelopmentMode } from './plugins/development.js';
import { serveAuthoringLogs } from './plugins/authoring/logs.js';
import { registerDevApiRoutes } from './plugins/dev-api/routes.js';
import { pluginStateCleanup } from './plugins/lifecycle-cleanup.js';
import { onPluginLifecycle } from './plugins/lifecycle-events.js';
import { releaseAppsMigrationGate } from './plugins/apps-migration-gate.js';
import { startAppsMigration } from './plugins/migrate-apps.js';
import type { PluginPermissionSource } from './capabilities/authorize.js';
import { createPluginRuntimes, type PluginRuntimes } from './plugins/runtime/index.js';
import { languageEvent, settingsEvent } from './plugins/runtime/settings-events.js';
import { PluginDispatcher } from './plugins/triggers/dispatcher.js';
import { servePluginTriggers } from './plugins/triggers/index.js';
import type { ResourceStore } from './resources.js';
import type { ServicePaths } from './storage.js';

export interface PluginServicesDeps {
  paths: ServicePaths;
  log: Logger;
  capabilityLayer: CapabilityLayer;
  permissions: PluginPermissionSource;
  notices: PluginNotices;
  resources: ResourceStore;
  /** Opens the install review or a plugin's page for `atd plugin push` (shell-present.ts). */
  presenter: Pick<ShellPresenter, 'open'>;
}

/** The plugin side of the service (plans T0.7 and T3), wired by `createService`. */
export interface PluginServices {
  runtimes: PluginRuntimes;
  /** Once the run manager exists: plugins may start tasks (the `agent` module, T3.7). */
  attachAgent(deps: AgentRunDeps): void;
  /** Routes and hooks on the built server; what they start stops when it closes. */
  serve(app: FastifyInstance): void;
  /** Ends the lifecycle cleanup; the service's stop calls it once the server closed. */
  stop(): void;
}

/**
 * Plugin-scoped service modules (net, notifications, status, resources), the cleanup of a plugin
 * turned off or removed (plugins/lifecycle-cleanup.ts), the runtimes, and what dispatches into
 * them: commands and triggers (one audited dispatcher), development mode, and the per-start move
 * of user apps into plugins (plugins/migrate-apps.ts). Runtimes receive
 * their settings and language once ready (settings-events.ts) and again after a config write or a
 * settings change. Every lifecycle event, wherever it came from (a route, a reinstall, a task
 * publishing a plugin, a consent answer), is announced to clients as `extensions`.
 */
export function createPluginServices(deps: PluginServicesDeps): PluginServices {
  const { modules, broker } = deps.capabilityLayer;
  const dataDir = deps.paths.root;
  const statusItems = new StatusItems(deps.permissions, () => statusDefaults(dataDir, deps.log));
  modules.register('net', netModule(), 'service');
  modules.register('notifications', deps.notices.module(), 'service');
  modules.register('status', statusItems.module(), 'service');
  modules.register('resources', resourcesModule(deps.resources), 'service');
  const stopCleanup = onPluginLifecycle(
    dataDir,
    pluginStateCleanup({
      capabilities: deps.capabilityLayer,
      notices: deps.notices,
      statusItems,
      resources: deps.resources,
    }),
  );
  const runtimes = createPluginRuntimes({
    dataDir,
    broker,
    consents: deps.capabilityLayer.consents,
    log: deps.log,
  });
  const dispatcher = new PluginDispatcher({
    runtimes,
    auditDir: deps.paths.auditDir,
    log: deps.log,
  });
  const development = new PluginDevelopmentMode({ dataDir, log: deps.log });
  // User apps become plugins once per start, after the plugin host's own steps and with every
  // lifecycle listener above in place; the app service waits for it (C38 §5, C39).
  const appsMigration = startAppsMigration({
    dataDir,
    log: deps.log,
    consents: deps.capabilityLayer.consents,
    permissions: deps.permissions,
  });

  const push = (pluginIds: Iterable<string>, event: () => Promise<RuntimeEvent>) => {
    void event().then(
      (value) => {
        for (const pluginId of pluginIds) runtimes.push(pluginId, value);
      },
      (error: unknown) =>
        deps.log.warn('Plugin runtimes did not receive a settings change.', {
          error: errorMessage(error),
        }),
    );
  };

  return {
    runtimes,
    attachAgent: (agent) => {
      modules.register('agent', agentModule(agent), 'service');
    },
    serve(app) {
      deps.notices.serve(app);
      statusItems.serve(app);
      runtimes.serve(app);
      serveContributions(app, { dataDir, log: deps.log, runtimes });
      serveSurfaces(app, { dataDir, log: deps.log, capabilities: deps.capabilityLayer, runtimes });
      const withdrawDispatcher = PluginDispatcher.serve(dataDir, dispatcher);
      servePluginTriggers(app, {
        dataDir,
        dispatcher,
        broker,
        resources: deps.resources,
        log: deps.log,
      });
      development.serve(app);
      serveAuthoringLogs(app, { dataDir, runtimes, log: deps.log });
      registerDevApiRoutes(app, {
        dataDir,
        log: deps.log,
        development,
        presenter: deps.presenter,
        runtimes,
        modules,
      });
      const stopAnnouncing = onPluginLifecycle(dataDir, () =>
        invalidateOffRoute(app, { type: 'invalidate', scope: 'extensions' }),
      );
      void appsMigration.done.then((migrated) => {
        if (!migrated) return;
        invalidateOffRoute(app, { type: 'invalidate', scope: 'apps' });
        invalidateOffRoute(app, { type: 'invalidate', scope: 'extensions' });
      });
      app.addHook('onResponse', async (request, reply) => {
        if (request.method === 'GET' || reply.statusCode >= 400) return;
        const route = request.routeOptions.url ?? '';
        if (route === '/v1/plugins/:id/config' || route === '/v1/plugins/:id/settings') {
          const { id } = request.params as { id: string };
          push([id], () => settingsEvent(dataDir, id, deps.log));
        } else if (route === '/v1/settings') {
          const running = new Set(runtimes.revisionsInUse().map(({ id }) => id));
          if (running.size) push(running, () => languageEvent(dataDir, deps.log));
        }
      });
      app.addHook('onClose', async () => {
        // Before the capability layer and the plugin host close: the app in progress lands whole.
        await appsMigration.stop();
        releaseAppsMigrationGate(dataDir);
        stopAnnouncing();
        withdrawDispatcher();
        await dispatcher.flush();
      });
    },
    stop: stopCleanup,
  };
}
