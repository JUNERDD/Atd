import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import { STREAM_AUTH_PROTOCOL_PREFIX } from '@atd/agent-contracts';
import type { ServicePaths } from './storage.js';
import { protectExistingWindowsFile, withWindowsPrivateDirectory } from './windows-storage.js';

/** New tokens inherit the protected directory ACL before the first secret byte is written. */
export async function withPrivateAuthDirectory<T>(
  paths: ServicePaths,
  operation: (signal?: AbortSignal) => Promise<T>,
): Promise<T> {
  if (process.platform !== 'win32') return operation();
  return withWindowsPrivateDirectory(path.dirname(paths.tokenFile), async (pin) => {
    pin.throwIfAborted();
    await protectExistingWindowsFile(paths.tokenFile);
    pin.throwIfAborted();
    await protectExistingWindowsFile(paths.pluginDevTokenFile);
    pin.throwIfAborted();
    return operation(pin);
  });
}

/** Loopback-only hosts accepted by default; remote access needs explicit config. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);

/** Constant-time bearer comparison that never throws on shape mismatch. */
export function bearerMatches(header: string | undefined, token: string): boolean {
  if (!header || !header.startsWith('Bearer ')) return false;
  const presented = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(token);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

/** Host is loopback or the exact configured listen host. */
export function hostAllowed(host: string | undefined, listenHost: string): boolean {
  const authority = /^(?:\[([\da-f:]+)\]|([\w.-]+))(?::\d{1,5})?$/i.exec(host ?? '');
  const name = (authority?.[1] ?? authority?.[2])?.toLowerCase();
  return name !== undefined && (LOOPBACK_HOSTS.has(name) || name === listenHost.toLowerCase());
}

/** Origin must be absent or loopback; browsers on other origins are rejected. */
export function originAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const hostname = new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return LOOPBACK_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

/** Typed auth failure mapped to HTTP 401/403 by the server layer. */
export class AuthError extends Error {
  constructor(
    readonly status: 401 | 403,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

/**
 * The credential a request presents. HTTP clients send `Authorization: Bearer`; the standard
 * `WebSocket` cannot set headers, so the stream upgrade carries it as the subprotocol
 * `ai.auth.<token>` instead. The service never selects that subprotocol, so it is not echoed.
 */
function presentedToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice('Bearer '.length);
  const offered = request.headers['sec-websocket-protocol'];
  if (typeof offered !== 'string') return null;
  const auth = offered
    .split(',')
    .map((item) => item.trim())
    .find((item) => item.startsWith(STREAM_AUTH_PROTOCOL_PREFIX));
  return auth ? auth.slice(STREAM_AUTH_PROTOCOL_PREFIX.length) : null;
}

/** Every route requires the service token; anything else is the 401 the error handler maps. */
export function authorize(request: FastifyRequest, token: string): void {
  const presented = presentedToken(request);
  if (!presented || !bearerMatches(`Bearer ${presented}`, token))
    throw new AuthError(401, 'Valid bearer authorization is required.');
}

/**
 * The check before every route: the main token reaches every route; the plugin development token
 * only routes declared with `access: 'developer'`, and anywhere else it is a 403, not a 401, so
 * its holder learns it presented the wrong kind of credential.
 */
export function authorizeRoute(
  request: FastifyRequest,
  tokens: { main: string; pluginDev: string },
): void {
  const presented = presentedToken(request);
  if (presented && bearerMatches(`Bearer ${presented}`, tokens.main)) return;
  if (!presented || !bearerMatches(`Bearer ${presented}`, tokens.pluginDev))
    throw new AuthError(401, 'Valid bearer authorization is required.');
  if (request.routeOptions.config.access !== 'developer')
    throw new AuthError(
      403,
      'The plugin development token reaches only the plugin development routes (/v1/admin/plugin-dev/*).',
    );
}
