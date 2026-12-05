import type { FastifyReply } from 'fastify';
import { errorMessage, type AppError } from '@atd/agent-contracts';
import { CAPABILITY_FAILURE_STATUS, CapabilityFailure } from '../capabilities/errors.js';

/**
 * A failure of the apps feature with the HTTP status and code it answers with. `code` is a
 * service error code (`protocol.ts`) for failures the service raises, or the code an app backend
 * threw (`app_error`, `not_found`, `cancelled`…), which the app's page reads from the envelope.
 * Routes answer these themselves (`sendAppFailure`); anything else reaches the server's handler.
 */
export class AppFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppFailure';
  }

  toWire(): AppError {
    return { code: this.code, message: this.message.slice(0, 4000) };
  }
}

/**
 * The HTTP status of every code an apps failure carries, in one table: the capability broker's
 * codes (`CAPABILITY_FAILURE_STATUS`: `bad_request`, `payload_too_large`, `cancelled`,
 * `timeout`…), the apps feature's own, and the codes capability hosts raise (`not_found`,
 * `auth_required`, `upstream_failed`…). A backend's answer carries only `{code, message}`, so its
 * status comes from here too; a code an app made up is an app error (422).
 */
const APP_FAILURE_STATUS: ReadonlyMap<string, number> = new Map([
  ...CAPABILITY_FAILURE_STATUS,
  ['not_found', 404],
  ['app_not_found', 404],
  ['forbidden', 403],
  ['app_capability_denied', 403],
  ['auth_required', 409],
  ['app_build_failed', 422],
  ['not_implemented', 501],
  ['upstream_failed', 502],
  ['bad_response', 502],
  ['app_backend_unavailable', 503],
]);

/** The HTTP status of an apps error code; codes an app backend made up are 422. */
export function backendErrorStatus(code: string): number {
  return APP_FAILURE_STATUS.get(code) ?? 422;
}

/** A failure whose status follows its code. */
export const appFailure = (code: string, message: string) =>
  new AppFailure(backendErrorStatus(code), code, message);

export const appNotFound = (appId: string) =>
  appFailure('app_not_found', `No app has the id ${appId}.`);

export const backendUnavailable = (message: string) =>
  appFailure('app_backend_unavailable', message);

export const capabilityDenied = (message: string) => appFailure('app_capability_denied', message);

export const buildFailed = (message: string) => appFailure('app_build_failed', message);

/** A failure from a backend's `{code, message}`. */
export function fromBackendError(error: AppError): AppFailure {
  return appFailure(error.code, error.message);
}

/**
 * The `{code, message}` of anything thrown, for IPC replies and stream lines. A capability
 * failure keeps its code, except that the broker's `capability_denied` is the App SDK's
 * `app_capability_denied`; its remedy is the plugin consent UI's and has no place here.
 */
export function toAppError(error: unknown, fallback = 'internal'): AppError {
  if (error instanceof AppFailure) return error.toWire();
  if (error instanceof CapabilityFailure) {
    const code = error.code === 'capability_denied' ? 'app_capability_denied' : error.code;
    return { code, message: error.message.slice(0, 4000) };
  }
  return { code: fallback, message: errorMessage(error).slice(0, 4000) };
}

/**
 * Wraps a route handler so an `AppFailure` answers with its own status and envelope; other
 * errors keep going to the server's error handler.
 */
export function appRoute<A extends unknown[], R>(
  handler: (...args: A) => Promise<R>,
): (...args: A) => Promise<R | FastifyReply> {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } catch (error) {
      const reply = args.find(isReply);
      if (error instanceof AppFailure && reply)
        return reply.status(error.status).send({ error: error.toWire() });
      throw error;
    }
  };
}

function isReply(value: unknown): value is FastifyReply {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    'send' in value &&
    'hijack' in value
  );
}
