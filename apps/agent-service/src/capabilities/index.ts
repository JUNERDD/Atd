import type { Logger } from '../logging.js';
import type { TelemetryService } from '../telemetry/index.js';
import type { ServicePaths } from '../storage.js';
import { CapabilityAudit } from './audit.js';
import type { CapabilityNotifier, CapabilityPrompts, PluginPermissionSource } from './authorize.js';
import { CapabilityBroker } from './broker.js';
import { CapabilityConsents } from './consents.js';
import { ModuleRegistry } from './registry.js';

export type {
  CapabilityNotifier,
  CapabilityPrompts,
  PluginCapabilityDeclaration,
  PluginPermissionSource,
  PluginPermissionView,
} from './authorize.js';
export { CapabilityBroker, type InvokeOptions } from './broker.js';
export { consumerOf, type CapabilityCaller, type TaskCaller } from './caller.js';
export { CapabilityConsents, type ConsentKey, type ConsentRevocation } from './consents.js';
export * from './errors.js';
export {
  ModuleRegistry,
  type EventContext,
  type EventHandler,
  type HostHandle,
  type ModuleHost,
  type OpContext,
  type OpHandler,
  type TaskApproval,
} from './registry.js';

export interface CapabilityLayerDeps {
  telemetry?: TelemetryService | undefined;
  paths: ServicePaths;
  log: Logger;
  /** The plugin host's permissions view (current and last reviewed declarations, hash). */
  plugins: PluginPermissionSource;
  /** Whether a window can show a consent prompt now. */
  prompts: CapabilityPrompts;
  /** Tells the user about a consent nobody could be asked for. */
  notifier: CapabilityNotifier;
}

/** The capability layer of one service profile. */
export interface CapabilityLayer {
  /** Where hosts register the modules they serve. */
  modules: ModuleRegistry;
  /** Plugin consents and waiting requests, for the consent routes and plugin pages. */
  consents: CapabilityConsents;
  /** The one entry point of every capability call and subscription. */
  broker: CapabilityBroker;
  /** Ends every call and wait and flushes the audit; waiting requests stay for the next start. */
  close(): Promise<void>;
}

/**
 * Builds the capability layer: the registry with no host registered yet, the consent store loaded
 * from `<dataDir>/capabilities/consents.json`, and the broker. Hosts register afterwards (the
 * service's own modules at startup, the shell's while its control stream is connected).
 */
export async function createCapabilityLayer(deps: CapabilityLayerDeps): Promise<CapabilityLayer> {
  const { paths, log, plugins, prompts, notifier } = deps;
  const modules = new ModuleRegistry();
  const consents = await CapabilityConsents.load(paths.root, log);
  const audit = new CapabilityAudit(paths.auditDir, log);
  const broker = new CapabilityBroker({
    telemetry: deps.telemetry,
    modules,
    consents,
    audit,
    log,
    plugins,
    prompts,
    notifier,
  });
  return {
    modules,
    consents,
    broker,
    close: async () => {
      broker.dispose();
      consents.dispose();
      await audit.flush();
    },
  };
}
