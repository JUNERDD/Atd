import type { FastifyInstance } from 'fastify';
import {
  parse,
  RendererTelemetryEnvelopeSchema,
  ShellTelemetryBatchRequestSchema,
  type ShellTelemetryBatchResponse,
  type TelemetryEventAck,
  type TelemetryStatusResponse,
} from '@atd/agent-contracts';
import { RENDERER_ROUTE, SHELL_ROUTE } from '../relay-routes.js';
import type { TelemetryService } from './service.js';

/**
 * Relay-classified telemetry HTTP routes:
 * - `GET /v1/telemetry/status` (`RENDERER_ROUTE`): switches, active gate, allowed fields, samples
 * - `POST /v1/telemetry/events` (`RENDERER_ROUTE`): closed renderer usage/error intake
 * - `POST /v1/admin/telemetry/events` (`SHELL_ROUTE`): native macOS shell usage/crash intake
 */
export function registerTelemetryRoutes(app: FastifyInstance, telemetry: TelemetryService): void {
  app.get('/v1/telemetry/status', RENDERER_ROUTE, async (): Promise<TelemetryStatusResponse> =>
    telemetry.getStatus(),
  );

  app.post('/v1/telemetry/events', RENDERER_ROUTE, async (request): Promise<TelemetryEventAck> => {
    const body = parse(RendererTelemetryEnvelopeSchema, request.body);
    return { accepted: telemetry.recordRendererEvent(body.event, body.occurredAtMs) };
  });

  app.post(
    '/v1/admin/telemetry/events',
    SHELL_ROUTE,
    async (request): Promise<ShellTelemetryBatchResponse> => {
      const body = parse(ShellTelemetryBatchRequestSchema, request.body);
      return { accepted: telemetry.recordShellBatch(body.events) };
    },
  );
}
