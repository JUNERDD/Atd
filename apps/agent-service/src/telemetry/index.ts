export {
  evaluateTelemetryEnvironment,
  resolveTelemetryHostMetadata,
  TELEMETRY_ALLOWED_FIELDS,
  type TelemetryEnvironment,
  type TelemetryHostMetadata,
} from './policy.js';
export { registerTelemetryRoutes } from './routes.js';
export { TelemetryService, type TelemetryServiceDeps } from './service.js';
export {
  classifyTaskErrorCategory,
  noteRunStarted,
  noteShortcutRun,
  recordTaskRunTelemetry,
  recordUnexpectedServiceError,
  resolveTaskTriggerKind,
  type RunFailureContext,
} from './task-hooks.js';
