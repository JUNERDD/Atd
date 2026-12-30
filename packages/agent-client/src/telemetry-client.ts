import {
  parse,
  RendererTelemetryEventRequestSchema,
  ShellTelemetryBatchRequestSchema,
  ShellTelemetryBatchResponseSchema,
  TelemetryEventAckSchema,
  TelemetryStatusResponseSchema,
  type RendererTelemetryEventRequest,
  type ShellTelemetryBatchRequest,
  type ShellTelemetryBatchResponse,
  type TelemetryEventAck,
  type TelemetryStatusResponse,
} from '@atd/agent-contracts';
import { manageRequest } from './manage-request.js';
import type { AgentClientOptions } from './types.js';

/** Current opt-in telemetry switches, effective activation state, and recent local samples. */
export function getTelemetryStatus(
  options: AgentClientOptions,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<TelemetryStatusResponse> {
  return manageRequest(
    options,
    '/v1/telemetry/status',
    'GET',
    undefined,
    (json) => parse(TelemetryStatusResponseSchema, json),
    fetchImpl,
    signal,
  );
}

/** Submits a single closed-schema renderer telemetry event to the local service. */
export function postTelemetryEvent(
  options: AgentClientOptions,
  request: RendererTelemetryEventRequest,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<TelemetryEventAck> {
  return manageRequest(
    options,
    '/v1/telemetry/events',
    'POST',
    parse(RendererTelemetryEventRequestSchema, request),
    (json) => parse(TelemetryEventAckSchema, json),
    fetchImpl,
    signal,
  );
}

/** Submits a batch of native macOS shell telemetry events through the admin intake route. */
export function postShellTelemetryEvents(
  options: AgentClientOptions,
  request: ShellTelemetryBatchRequest,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<ShellTelemetryBatchResponse> {
  return manageRequest(
    options,
    '/v1/admin/telemetry/events',
    'POST',
    parse(ShellTelemetryBatchRequestSchema, request),
    (json) => parse(ShellTelemetryBatchResponseSchema, json),
    fetchImpl,
    signal,
  );
}
