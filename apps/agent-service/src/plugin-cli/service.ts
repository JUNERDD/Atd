import {
  ATD_HOST_API_VERSION,
  ErrorEnvelopeSchema,
  parse,
  PLUGIN_DEV_HOST_API_HEADER,
} from '@atd/agent-contracts';
import type { Static, TSchema } from 'typebox';
import { readEndpoint, readPluginDevToken } from '../config.js';
import { cliBuild } from './context.js';
import { CliError, EXIT } from './output.js';

/**
 * The running Atd as `atd plugin` reaches it: the address in `endpoint.json` and the plugin
 * development token beside it, never the main token. The developer routes are all it can call.
 * A CLI from another Atd build than the running service is told to restart Atd: the build ids
 * must match, or, where either side is a development build without one, the host API versions.
 */

const RESTART =
  'The running Atd is another build than this CLI (it was updated or rebuilt); quit and reopen Atd, then retry.';

export const NOT_RUNNING =
  'Atd is not running for this data dir; open Atd (for a development build, run `pnpm dev`) and retry.';

/** No service answered at the endpoint: Atd is not running, or its endpoint file is stale. */
export class ServiceDown extends Error {}

/** A developer route's error answer. */
export class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class ServiceClient {
  constructor(
    private readonly url: string,
    private readonly token: string,
    /** Compare host API versions: one side has no build id. */
    private readonly compareHostApi: boolean,
  ) {}

  /** Calls a developer route and validates its answer against `schema`. */
  async call<S extends TSchema>(
    schema: S,
    method: 'GET' | 'POST',
    route: string,
    body?: unknown,
  ): Promise<Static<S>> {
    let response: Response;
    try {
      response = await fetch(`${this.url}${route}`, {
        redirect: 'error',
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ServiceDown(NOT_RUNNING);
    }
    const hostApi = response.headers.get(PLUGIN_DEV_HOST_API_HEADER);
    // A service without the header predates the developer routes.
    if (hostApi === null || (this.compareHostApi && hostApi !== ATD_HOST_API_VERSION))
      throw new CliError(RESTART, EXIT.unavailable);
    const json: unknown = await response.json().catch(() => null);
    if (response.ok) return parse(schema, json);
    if (response.status === 401)
      throw new CliError(
        'Atd refused the plugin development token; it may have just restarted. Retry.',
        EXIT.unavailable,
      );
    let message = `Atd answered HTTP ${response.status}.`;
    try {
      message = parse(ErrorEnvelopeSchema, json).error.message;
    } catch {
      // Not an error envelope: the status says enough.
    }
    throw new ServiceError(response.status, message);
  }
}

/**
 * The client of the service running for `dataDir`, or null when none announced itself there (no
 * endpoint, or no development token). Throws exit 3 when the endpoint names another build.
 */
export async function connect(dataDir: string): Promise<ServiceClient | null> {
  const endpoint = await readEndpoint(dataDir);
  if (!endpoint) return null;
  const token = await readPluginDevToken(dataDir, endpoint.serviceId);
  if (!token) return null;
  const { buildId } = await cliBuild();
  if (buildId !== undefined && endpoint.buildId !== undefined && buildId !== endpoint.buildId)
    throw new CliError(RESTART, EXIT.unavailable);
  return new ServiceClient(
    endpoint.url,
    token,
    buildId === undefined || endpoint.buildId === undefined,
  );
}

/** `connect`, for commands that need the service: exit 3 without one. */
export async function requireService(dataDir: string): Promise<ServiceClient> {
  const client = await connect(dataDir);
  if (!client) throw new CliError(NOT_RUNNING, EXIT.unavailable);
  return client;
}

/** Maps a failed developer call to the CLI's exit codes; rethrows anything else. */
export function serviceFailure(error: unknown): never {
  if (error instanceof ServiceDown) throw new CliError(error.message, EXIT.unavailable);
  if (error instanceof ServiceError)
    throw new CliError(error.message, error.status === 400 ? EXIT.usage : EXIT.failed);
  throw error;
}
