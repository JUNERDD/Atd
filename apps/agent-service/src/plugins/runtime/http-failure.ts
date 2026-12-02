import type { ErrorCode, ErrorEnvelope } from '@atd/agent-contracts';
import type { FastifyReply } from 'fastify';
import { RuntimeFailure } from './errors.js';

/** A runtime failure as an HTTP answer (contracts `ErrorCodeSchema`, C26 amendment). */
export interface RuntimeHttpFailure {
  status: number;
  code: ErrorCode;
  message: string;
}

/**
 * The one mapping from `RuntimeFailure` codes to HTTP errors, for every route that dispatches into
 * a plugin runtime, so the renderer words the same few codes wherever it calls one:
 * - the manager's `runtime_blocked`, `trust_required` (409), `runtime_failed`,
 *   `runtime_unavailable` (503) keep their code; `runtime_registry_mismatch` and a call cut off by
 *   a stop (`cancelled`) read as `runtime_unavailable`, since the runtime cannot serve it now;
 * - the IPC `timeout` is 504 `runtime_timeout`, `payload_too_large` stays 413;
 * - anything else came from the plugin's own code (`app_error`, `bad_response`, a code the plugin
 *   threw) and is 502 `plugin_error` carrying the plugin's message.
 */
export function runtimeHttpFailure(failure: RuntimeFailure): RuntimeHttpFailure {
  const { message } = failure.toWire();
  switch (failure.code) {
    case 'runtime_blocked':
    case 'trust_required':
      return { status: 409, code: failure.code, message };
    case 'runtime_failed':
    case 'runtime_unavailable':
      return { status: 503, code: failure.code, message };
    case 'runtime_registry_mismatch':
    case 'runtime_limits':
    case 'cancelled':
      return { status: 503, code: 'runtime_unavailable', message };
    case 'timeout':
      return { status: 504, code: 'runtime_timeout', message };
    case 'payload_too_large':
      return { status: 413, code: 'payload_too_large', message };
    default:
      return { status: 502, code: 'plugin_error', message };
  }
}

/**
 * Runs a route's dispatch into a plugin runtime and answers a `RuntimeFailure` it throws with the
 * error envelope `runtimeHttpFailure` maps it to; any other error goes to the server's handler.
 */
export async function answeringRuntimeFailures<T>(
  reply: FastifyReply,
  dispatch: () => Promise<T>,
): Promise<T | FastifyReply> {
  try {
    return await dispatch();
  } catch (error) {
    if (!(error instanceof RuntimeFailure)) throw error;
    const { status, code, message } = runtimeHttpFailure(error);
    const envelope: ErrorEnvelope = { error: { code, message } };
    return reply.code(status).send(envelope);
  }
}
