import type { FastifyInstance } from 'fastify';
import { registerAppRoutes } from './apps/routes.js';
import type { CapabilityBroker, CapabilityConsents } from './capabilities/index.js';
import { registerCommandRoutes } from './commands/routes.js';
import type { ServiceConfig } from './config.js';
import type { FolderStore } from './folders/store.js';
import type { Ledger } from './ledger.js';
import type { Logger } from './logging.js';
import { registerMcpStageRoute } from './mcp/stage-routes.js';
import { registerMemoryRoutes } from './memory/index.js';
import { registerProviderRoutes } from './providers/routes.js';
import { registerReferenceStageRoute } from './references/routes.js';
import { registerResourceRoutes } from './resources/routes.js';
import type { RunnerManager } from './runner-manager.js';
import { registerSettingsRoutes } from './settings/routes.js';
import type { SettingsStore } from './settings/store.js';
import { registerTaskManageRoutes } from './tasks/manage.js';
import { registerPreviewRoute } from './tasks/preview.js';
import type { TelemetryService } from './telemetry/index.js';
import { registerViewRoutes } from './views/routes.js';

export interface ManageContext {
  telemetry?: TelemetryService | undefined;
  config: ServiceConfig;
  ledger: Ledger;
  manager: RunnerManager;
  settings: SettingsStore;
  folders: FolderStore;
  log: Logger;
  /** The live capability consents, which hold every app's grants. */
  capabilityConsents: CapabilityConsents;
  /** The broker every app backend's capability requests go through. */
  capabilityBroker: CapabilityBroker;
}

/**
 * T6b management mounts (service v1.2 candidate): providers, commands,
 * memory, task PATCH/DELETE/fork/queue-replace, read-only preview, resource
 * download, the MCP and reference next-run staging writes, the shared
 * user settings (including the shell allowlist), user apps with their widgets,
 * and the documents of a task's generative views (shell only).
 */
export function registerManageRoutes(app: FastifyInstance, ctx: ManageContext): void {
  registerProviderRoutes(app, {
    telemetry: ctx.telemetry,
    serviceId: ctx.config.serviceId,
    dataDir: ctx.config.paths.root,
  });
  registerCommandRoutes(app, {
    dataDir: ctx.config.paths.root,
    telemetry: ctx.telemetry,
    launch: { paths: ctx.config.paths, ledger: ctx.ledger, manager: ctx.manager },
    log: ctx.log,
  });
  registerMemoryRoutes(app, { agentDir: ctx.config.paths.agentDir, log: ctx.log });
  registerTaskManageRoutes(app, {
    ledger: ctx.ledger,
    manager: ctx.manager,
    paths: ctx.config.paths,
    folders: ctx.folders,
  });
  registerPreviewRoute(app, { dataDir: ctx.config.paths.root, ledger: ctx.ledger });
  registerResourceRoutes(app, { ledger: ctx.ledger, paths: ctx.config.paths });
  registerMcpStageRoute(app, { dataDir: ctx.config.paths.root });
  registerReferenceStageRoute(app, { dataDir: ctx.config.paths.root });
  registerSettingsRoutes(app, ctx.settings, ctx.config.paths.root, ctx.log);
  registerAppRoutes(app, {
    paths: ctx.config.paths,
    ledger: ctx.ledger,
    manager: ctx.manager,
    log: ctx.log,
    capabilityConsents: ctx.capabilityConsents,
    capabilityBroker: ctx.capabilityBroker,
  });
  registerViewRoutes(app, { ledger: ctx.ledger });
}
