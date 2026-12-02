import {
  errorMessage,
  NET_FETCH_MAX_BODY_BYTES,
  type NetFetchInput,
  type NetFetchOutput,
} from '@atd/agent-contracts';
import { loadWebPackage } from '../../harness/web/package.js';
import { CapabilityFailure, capabilityDenied, payloadTooLarge } from '../errors.js';

/** Redirects one call follows, as a browser would follow at most a few. */
const MAX_REDIRECTS = 5;
/** The longest URL a call reaches, redirects included (`NetFetchInputSchema`). */
const MAX_URL_LENGTH = 2048;
/** `NetFetchOutputSchema`'s bounds on the response headers handed back. */
const MAX_RESPONSE_HEADERS = 128;
const MAX_HEADER_NAME_LENGTH = 256;
const MAX_HEADER_VALUE_LENGTH = 8192;

/**
 * Headers the transport owns: framing, connection management and proxy credentials. A plugin
 * setting one could smuggle a second request or reach the proxy, so the call is refused.
 */
const TRANSPORT_HEADERS: ReadonlySet<string> = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'content-length',
  'expect',
  'proxy-authorization',
  'proxy-connection',
]);

/** Credentials a plugin may send to the origin it names, never to another one it redirects to. */
const CREDENTIAL_HEADERS = ['authorization', 'cookie'] as const;

const badRequest = (message: string) => new CapabilityFailure('bad_request', message);

/**
 * The hostname a `net.fetch` call reaches first, which authorization checks against the plugin's
 * declared and reviewed hosts. A URL carrying a user name or password is refused: credentials go
 * in a header, which a redirect to another origin drops.
 */
export function fetchHost(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw badRequest('net.fetch needs an absolute http or https URL.');
  }
  if (parsed.username || parsed.password)
    throw badRequest('A net.fetch URL cannot carry credentials; send them in a header instead.');
  return parsed.hostname;
}

export interface ProxyFetchOptions {
  /** Ends the request and the body read: the caller left, the call timed out or was revoked. */
  signal: AbortSignal;
  /** Whether the caller may reach `host` now; asked again for every redirect target. */
  allowsHost: (host: string) => boolean;
}

/**
 * Performs one `net.fetch` call on the service's outbound path: pi-web-access's `fetchRemoteUrl`
 * over the global fetch, which the system proxy's dispatcher carries (network/system-proxy.ts),
 * as the agent's web tools do (harness/web/fetch.ts). Every hop must resolve to a public address
 * and is followed manually, so each redirect target is checked against `allowsHost` before any
 * request reaches it. The global fetch keeps no cookie jar or credential cache, so nothing a call
 * receives reaches another call or another plugin. The response body is read up to
 * `NET_FETCH_MAX_BODY_BYTES`; a larger one fails with `payload_too_large`.
 */
export async function proxyFetch(
  input: NetFetchInput,
  options: ProxyFetchOptions,
): Promise<NetFetchOutput> {
  const method = input.method ?? 'GET';
  const headers = requestHeaders(input.headers);
  if (input.body && (method === 'GET' || method === 'HEAD'))
    throw badRequest(`A ${method} request carries no body.`);
  const body = !input.body
    ? undefined
    : 'text' in input.body
      ? input.body.text
      : Buffer.from(input.body.base64, 'base64');
  const web = await loadWebPackage();
  let response: Response;
  try {
    response = await web.fetchRemoteUrl(
      input.url,
      { method, headers, signal: options.signal, ...(body === undefined ? {} : { body }) },
      {
        // No proxy trust and no private ranges: every hop must resolve to a public address.
        allowRanges: [],
        trustEnvProxy: false,
        maxRedirects: MAX_REDIRECTS,
        onRedirect: (hop) => redirected(hop, options.allowsHost),
      },
    );
  } catch (error) {
    throw upstreamFailure(error);
  }
  let bytes: Buffer;
  try {
    bytes = method === 'HEAD' ? await discard(response) : await readBody(response);
  } catch (error) {
    throw upstreamFailure(error);
  }
  return {
    url: response.url || input.url,
    status: response.status,
    headers: responseHeaders(response.headers),
    bodyBase64: bytes.toString('base64'),
  };
}

/** The plugin's headers, refused when one is malformed or one the transport owns. */
function requestHeaders(record: NetFetchInput['headers']): Headers {
  let headers: Headers;
  try {
    headers = new Headers(record);
  } catch (error) {
    throw badRequest(`A request header is invalid: ${errorMessage(error)}`);
  }
  for (const name of headers.keys())
    if (TRANSPORT_HEADERS.has(name)) throw badRequest(`net.fetch sets the ${name} header itself.`);
  return headers;
}

/**
 * One redirect: its target must be a host the caller may reach (else `capability_denied`, before
 * any request is sent there), and a move to another origin drops the credential headers.
 */
function redirected(
  hop: { from: URL; to: URL; init: RequestInit; response: Response },
  allowsHost: (host: string) => boolean,
): RequestInit {
  const { from, to, init, response } = hop;
  // The redirect's own body is never read; cancelling it frees its connection.
  response.body?.cancel().catch(() => undefined);
  if (to.href.length > MAX_URL_LENGTH)
    throw new CapabilityFailure(
      'upstream_failed',
      `${from.hostname} redirected to a URL longer than ${MAX_URL_LENGTH} characters.`,
    );
  if (to.username || to.password)
    throw new CapabilityFailure(
      'upstream_failed',
      `${from.hostname} redirected to a URL carrying credentials.`,
    );
  if (!allowsHost(to.hostname))
    throw capabilityDenied(
      `${from.hostname} redirected to ${to.hostname}, which the plugin may not reach.`,
    );
  if (to.origin === from.origin) return init;
  const headers = new Headers(init.headers);
  for (const name of CREDENTIAL_HEADERS) headers.delete(name);
  return { ...init, headers };
}

/** The response headers as `NetFetchOutputSchema` bounds them; repeated ones are joined. */
function responseHeaders(headers: Headers): Record<string, string> {
  const kept = new Map<string, string>();
  headers.forEach((value, name) => {
    if (name.length > MAX_HEADER_NAME_LENGTH) return;
    const earlier = kept.get(name);
    if (earlier === undefined && kept.size >= MAX_RESPONSE_HEADERS) return;
    const joined = earlier === undefined ? value : `${earlier}, ${value}`;
    kept.set(name, joined.slice(0, MAX_HEADER_VALUE_LENGTH));
  });
  return Object.fromEntries(kept);
}

async function discard(response: Response): Promise<Buffer> {
  await response.body?.cancel();
  return Buffer.alloc(0);
}

/** The body, read up to the limit; a larger one fails instead of being cut. */
async function readBody(response: Response): Promise<Buffer> {
  const limit = NET_FETCH_MAX_BODY_BYTES;
  const tooLarge = () =>
    payloadTooLarge(`The response body is larger than ${limit / 1024 / 1024} MiB.`);
  const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

/**
 * What a failed request reports: a capability failure as it is (a refused redirect, a body over
 * the limit), anything else — a refused private address, DNS, TLS, a reset, too many redirects —
 * as `upstream_failed` with its message and, for the global fetch's `fetch failed`, its cause.
 */
function upstreamFailure(error: unknown): CapabilityFailure {
  if (error instanceof CapabilityFailure) return error;
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined;
  const message = cause ? `${errorMessage(error)}: ${cause.message}` : errorMessage(error);
  return new CapabilityFailure('upstream_failed', message);
}
