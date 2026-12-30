import { DEFAULT_PERMISSION_TIER, errorMessage, type PermissionTier } from '@atd/agent-contracts';
import { AddonRegistry } from './addons/index.js';
import { AppOverlayStore } from './apps/plugin/overlay-store.js';
import { AutomationService } from './automations/service.js';
import { createCapabilityLayer } from './capabilities/index.js';
import { PluginNotices } from './capabilities/modules/notifications.js';
import { registerServiceModules } from './capabilities/modules/service-modules.js';
import { ShellHost } from './capabilities/shell-host.js';
import { launchCommand } from './commands/launch.js';
import { automationComputer } from './automations/computer-deps.js';
import { createComputerGrantCheck } from './computer/grants-live.js';
import { ComputerRuntime } from './computer/runtime.js';
import { syncStarterCommands } from './commands/starters.js';
import { CommandStore } from './commands/store.js';
import {
  clearEndpoint,
  readBuildId,
  releaseLock,
  writeEndpoint,
  type ServiceConfig,
} from './config.js';
import { ConfirmStore } from './confirms.js';
import { EventLog } from './event-log.js';
import { FolderStore } from './folders/store.js';
import { invalidateOffRoute } from './invalidate.js';
import { Ledger } from './ledger.js';
import { createLogger } from './logging.js';
import { migrateMcpSecrets } from './mcp/secrets-migration.js';
import { createMemoryConsolidator } from './memory/consolidation/index.js';
import { createSystemProxy, type SystemProxy } from './network/system-proxy.js';
import { readPluginAutomations } from './plugins/automations.js';
import { PluginConsentUi } from './plugins/consent-routes.js';
import { setDevCatalogEnabled } from './plugins/dev-catalog.js';
import { PluginHost } from './plugins/host.js';
import { pluginPermissionSource } from './plugins/permissions.js';
import { shortcutHoldingCommands } from './plugins/shortcut-suggestions.js';
import { createPluginServices } from './plugin-services.js';
import { recoverService } from './recovery.js';
import { ResourceStore } from './resources.js';
import { RunnerManager } from './runner-manager.js';
import { buildServer, type ServerDeps } from './server.js';
import type { ServiceHandle } from './service-handle.js';
import { mcpAuthorityDeps } from './server-routes.js';
import { effectiveLanguage } from './settings/language.js';
import { SettingsStore } from './settings/store.js';
import { SystemActivity } from './system-activity.js';
import type { RunnerContext } from './task-runner.js';
import { NextStepJobs } from './tasks/next-steps.js';
import { TaskTitles } from './tasks/titles.js';
import { TelemetryService } from './telemetry/index.js';
import type { SyncProfile } from './development/plan.js';

export type { ServiceConfig } from './config.js';
export type { RecoveryReport } from './recovery.js';
export type { ServiceHandle } from './service-handle.js';
export { Ledger } from './ledger.js';
export { EventLog } from './event-log.js';
export { ConfirmStore } from './confirms.js';
export { ShellHost } from './capabilities/shell-host.js';
export { RunnerManager } from './runner-manager.js';
export { TaskRunner } from './task-runner.js';
export { ComputerRuntime } from './computer/runtime.js';

/**
 * Importable service entry. Wires ledger, events, confirms, capabilities,
 * resources, runners and transport; `start` listens and publishes the
 * endpoint, `stop` drains runs, closes HTTP and MCP, settles the plugin host,
 * and releases the dataDir lock. Every stop trigger shares one run of those steps.
 */
export async function createService(
  config: ServiceConfig,
  options: {
    /** A host may establish networking before spawning helpers; the service adopts its lifetime. */
    systemProxy?: SystemProxy;
    /** The CLI's `--tier` flag, passed through when given. */
    tier?: PermissionTier | undefined;
    /** Explicit development CLI capability; packaged app launchers leave it off. */
    development?: SyncProfile | undefined;
    /**
     * Answers `POST /v1/admin/shutdown` once the reply is out. Only the process
     * host may exit, so the CLI passes the stop-then-exit handler its signals
     * use; without one the route only stops the service.
     */
    onShutdownRequest?: () => void;
  } = {},
): Promise<ServiceHandle> {
  // Pi code that is given no directory resolves the agent dir from this: pi-subagents' config and
  // agent discovery, and pi-web-access's `web-search.json` and DuckDuckGo cooldown file (its first
  // read is cached for the process). Set before any task runs, so none of them reaches the user's
  // own `~/.pi/agent`; the processes the service starts inherit it.
  process.env.PI_CODING_AGENT_DIR = config.paths.agentDir;
  const log = createLogger(process.env.AI_AGENT_LOG_LEVEL === 'debug' ? 'debug' : 'info');
  const systemProxy = options.systemProxy ?? (await createSystemProxy(log));
  const startedAt = new Date().toISOString();
  const tier = options.tier ?? DEFAULT_PERMISSION_TIER;
  const isDev = options.development !== undefined;
  setDevCatalogEnabled(config.paths.root, isDev);
  // Load independent profile stores and migrate legacy MCP secrets concurrently before recovery.
  const [ledger, addons, settings, folders, buildId] = await Promise.all([
    Ledger.load(config.paths),
    AddonRegistry.create({ dataDir: config.paths.root, development: isDev, log }),
    SettingsStore.load(config.paths.root, tier),
    FolderStore.load(config.paths.root),
    readBuildId(),
    migrateMcpSecrets(config.paths.root, config.serviceId, log).catch((error: unknown) =>
      log.warn('MCP values were not moved into the OS keyring; the next start retries.', {
        error: errorMessage(error),
      }),
    ),
  ]);
  const telemetry = await TelemetryService.create({
    dataDir: config.paths.root,
    settings,
    isDevelopment: isDev,
    buildId,
    log,
  });
  const events = new EventLog(config.serviceId, config.epoch);
  const confirms = new ConfirmStore(ledger, events, log, telemetry);
  const resources = new ResourceStore(ledger, config.paths);
  // The unified capability layer (plan T0). Authorization reads installed plugins from the plugin
  // host (plugins/permissions.ts); consent prompts wait only while a settings window can show them
  // (plugins/consent-routes.ts), otherwise a plugin notice points to the waiting request.
  const pluginPermissions = pluginPermissionSource(config.paths.root);
  const pluginNotices = new PluginNotices(pluginPermissions);
  const consentUi = new PluginConsentUi(config.paths.root, log, pluginNotices);
  const capabilityLayer = await createCapabilityLayer({
    telemetry,
    paths: config.paths,
    log,
    plugins: pluginPermissions,
    prompts: consentUi,
    notifier: pluginNotices,
  });
  // The shell modules, registered per shell connection while its control stream is connected.
  const shellHost = new ShellHost({ modules: capabilityLayer.modules, events, log });
  const mcpIdentity = mcpAuthorityDeps({ config, events, confirms, resources, settings, log });
  registerServiceModules(capabilityLayer.modules, { paths: config.paths, log, mcp: mcpIdentity });
  // Plugin-scoped modules, lifecycle cleanup, runtimes and what dispatches into them (plan T3).
  const plugins = createPluginServices({
    paths: config.paths,
    log,
    capabilityLayer,
    permissions: pluginPermissions,
    notices: pluginNotices,
    resources,
    presenter: shellHost.presenter,
  });
  const { runtimes } = plugins;
  // Grants and trials are checked by the automations module; until it injects its check through
  // `computer.setGrantCheck`, every recipe-bound computer action is refused (grant-check.ts).
  const [computer, report] = await Promise.all([
    ComputerRuntime.create({ dataDir: config.paths.root, log, addons, development: isDev }),
    recoverService({ ledger, events, confirms, log }),
    effectiveLanguage(settings.current().settings.language)
      .then((language) => syncStarterCommands(config.paths.root, language))
      .catch((error: unknown) => {
        log.warn('The starter commands were not added or updated; the next start retries.', {
          error: errorMessage(error),
        });
        return null;
      })
      .then((store) => store ?? CommandStore.load(config.paths.root))
      .then((store) => shortcutHoldingCommands(config.paths.root, store))
      .then((commands) => settings.releaseTakenAddedShortcuts(commands))
      .catch((error: unknown) =>
        log.warn('A new app shortcut may share keys in use; the next start checks again.', {
          error: errorMessage(error),
        }),
      ),
  ]);
  // Reads settings, answers and automation names once runs complete, after all three exist.
  const nextSteps = new NextStepJobs({
    ledger,
    events,
    paths: config.paths,
    log,
    enabled: () => settings.current().settings.nextSteps,
    blocks: async (taskId) => (await manager.snapshot(taskId)).blocks,
    automations: () => automations.store.data.definitions.automations.map(({ name }) => name),
    notify: (taskId) => invalidateOffRoute(app, { type: 'invalidate', scope: 'task', taskId }),
  });
  const runnerContext: RunnerContext = {
    ledger,
    events,
    confirms,
    shellHost,
    capabilityLayer,
    computer,
    paths: config.paths,
    log,
    tier,
    nextSteps,
    runtimes,
    notices: pluginNotices,
    telemetry,
  };
  const titles = new TaskTitles({
    ledger,
    paths: config.paths,
    log,
    enabled: () => settings.current().settings.summaryTitles,
    notify: (taskId) => invalidateOffRoute(app, { type: 'invalidate', scope: 'task', taskId }),
  });
  const manager = new RunnerManager({
    ctx: runnerContext,
    resources,
    folders,
    log,
    newTaskTier: () => settings.newTaskTier(),
    titles,
  });
  plugins.attachAgent({ paths: config.paths, ledger, manager, events });
  // After recovery and before any run dispatches: its reconciliation may cancel queued runs.
  const automations = await AutomationService.create({
    telemetry,
    paths: config.paths,
    ledger,
    events,
    manager,
    launchCommand: (request, internal) =>
      launchCommand({ paths: config.paths, ledger, manager }, request, internal),
    folders,
    resources,
    consolidateMemory: createMemoryConsolidator({ paths: config.paths, log }),
    activity: new SystemActivity(),
    language: () => settings.current().settings.language,
    log,
    computer: automationComputer(computer),
    pluginAutomations: () => readPluginAutomations(config.paths.root, log),
  });
  computer.setGrantCheck(createComputerGrantCheck(automations.store, computer.bindings));

  let stopping: (() => Promise<void>) | null = null;
  const serverDeps: ServerDeps = {
    systemProxy,
    config,
    development: options.development,
    ledger,
    events,
    confirms,
    shellHost,
    capabilityLayer,
    resources,
    computer,
    addons,
    manager,
    settings,
    folders,
    automations,
    telemetry,
    log,
    startedAt,
    onShutdown:
      options.onShutdownRequest ??
      (() => {
        if (stopping)
          void stopping().catch((error: unknown) =>
            log.error('Shutdown failed.', { error: String(error) }),
          );
      }),
  };
  const app = await buildServer(serverDeps);
  plugins.serve(app);
  consentUi.serve(app, capabilityLayer.consents);
  // Runs drain and HTTP closes first, so MCP has lost its callers when the
  // close ends every MCP connection (base and per-task aliases) and its
  // stdio children. The plugin host settles after everything that reaches it,
  // so its creation (started with the service, unawaited) stops writing under
  // the dataDir, and the app overlays after it, which its creation may write;
  // only then does the lock free the profile for a new service.
  // Clearing the endpoint tells the native supervisor the stop has finished
  // (`ServiceStopper`): it gives the process a short grace to exit, then kills it.
  const stopService = async () => {
    // Stop automations and add-on installs together: both flip stopping synchronously, so aborting
    // add-on downloads unblocks any automation launch awaiting an outdated engine update.
    await Promise.all([automations.stop(), addons.stop()]);
    // The host stops every computer action first; the runs then drain with the manager.
    await computer.stopAll('shuttingDown');
    await manager.shutdown();
    await app.close();
    plugins.stop();
    await capabilityLayer.close();
    const { McpAuthority } = await import('./mcp/authority.js');
    await McpAuthority.closeFor(config.paths.root);
    await PluginHost.closeFor(config.paths.root);
    await AppOverlayStore.closeFor(config.paths.root);
    await telemetry.shutdown();
    await systemProxy.close();
    await clearEndpoint(config.paths);
    await releaseLock(config.paths);
  };
  // A signal that lands during an admin shutdown awaits the same run instead
  // of draining again and releasing the lock under it.
  let stopped: Promise<void> | null = null;

  const handle: ServiceHandle = {
    config,
    ledger,
    events,
    confirms,
    shellHost,
    capabilityLayer,
    resources,
    computer,
    manager,
    automations,
    telemetry,
    log,
    startedAt,
    report,
    start: async () => {
      const address = await app.listen({ host: config.host, port: config.port });
      const bound = app.server.address();
      const port = typeof bound === 'object' && bound ? bound.port : config.port;
      config.port = port;
      await writeEndpoint(config.paths, {
        serviceId: config.serviceId,
        protocolVersion: '1',
        epoch: config.epoch,
        host: config.host,
        port,
        url: address,
        pid: process.pid,
        startedAt,
        ...(buildId === undefined ? {} : { buildId }),
      });
      manager.dispatch();
      // After the recovered queue: their runs go first, then missed occurrences after a grace.
      automations.start();
      // Outdated add-ons are replaced in the background once the routes that show it answer.
      addons.start();
      // The MCP authority is not loaded here: the desktop calls no MCP route on connect, and the
      // load reads the server records, launch approvals and saved sign-ins. The first MCP request
      // or run loads it, cached per dataDir (mcp/authority.ts).
      return { url: address, port };
    },
    stop: () => (stopped ??= stopService()),
  };
  stopping = handle.stop;
  telemetry.recordSessionStarted();
  return handle;
}
