export {
  evaluateTelemetryEnvironment,
  TELEMETRY_ALLOWED_FIELDS,
  type TelemetryEnvironment,
} from './policy.js';
export { registerTelemetryRoutes } from './routes.js';
export { TelemetryService, type TelemetryServiceDeps } from './service.js';
export {
  classifyTaskErrorCategory,
  noteRunStarted,
  noteRunAccepted,
  runObservation,
  recordTaskRunTelemetry,
  recordUnexpectedServiceError,
  resolveTaskTriggerKind,
  type RunFailureContext,
} from './task-hooks.js';
export type { TelemetryObservation } from './observation.js';
