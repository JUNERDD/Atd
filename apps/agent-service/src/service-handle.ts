import type { AutomationService } from './automations/service.js';
import type { CapabilityLayer } from './capabilities/index.js';
import type { ShellHost } from './capabilities/shell-host.js';
import type { ComputerRuntime } from './computer/runtime.js';
import type { ServiceConfig } from './config.js';
import type { ConfirmStore } from './confirms.js';
import type { EventLog } from './event-log.js';
import type { Ledger } from './ledger.js';
import type { Logger } from './logging.js';
import type { RecoveryReport } from './recovery.js';
import type { ResourceStore } from './resources.js';
import type { RunnerManager } from './runner-manager.js';
import type { TelemetryService } from './telemetry/index.js';

/**
 * What `createService` (index.ts) gives its host: the profile's stores and runtimes, and `start`
 * and `stop`, which every stop trigger shares.
 */
export interface ServiceHandle {
  config: ServiceConfig;
  ledger: Ledger;
  events: EventLog;
  confirms: ConfirmStore;
  shellHost: ShellHost;
  capabilityLayer: CapabilityLayer;
  resources: ResourceStore;
  computer: ComputerRuntime;
  manager: RunnerManager;
  automations: AutomationService;
  telemetry: TelemetryService;
  log: Logger;
  startedAt: string;
  report: RecoveryReport;
  start: () => Promise<{ url: string; port: number }>;
  stop: () => Promise<void>;
}
