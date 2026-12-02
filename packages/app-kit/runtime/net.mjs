// @ts-check
/**
 * The network of a runtime child. A sandboxed runtime without direct access (the service spawns it
 * with `ATD_RUNTIME_NETWORK=denied`) reaches hosts only through the service's `net.fetch` op, which
 * checks each host against what the code declared and the user granted (D15, C39). App backends
 * get it as `ctx.net.fetch(url, init)`, shaped like `fetch` so moving a `fetch` call over changes
 * only its name; plugins get the op itself as `atd.net.fetch`.
 */
import { capCall } from './ipc.mjs';

/** @typedef {import('../src/contracts.ts').NetFetchInput} NetFetchInput */
/** @typedef {import('../src/contracts.ts').NetFetchOutput} NetFetchOutput */
/** @typedef {import('../src/sdk/server/types.ts').NetFetchInit} NetFetchInit */

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
/** Statuses whose response has no body, which `Response` refuses to be given one. */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/**
 * The request body as the op carries it: text or base64 bytes. Like `fetch`, a string defaults
 * the content type to plain text and form fields to the URL-encoded form type.
 * @param {NetFetchInit['body']} body
 * @param {Headers} headers
 * @returns {NetFetchInput['body']}
 */
function bodyOf(body, headers) {
  if (body === undefined || body === null) return undefined;
  const contentType = (/** @type {string} */ type) => {
    if (!headers.has('content-type')) headers.set('content-type', type);
  };
  if (typeof body === 'string') {
    contentType('text/plain;charset=UTF-8');
    return { text: body };
  }
  if (body instanceof URLSearchParams) {
    contentType('application/x-www-form-urlencoded;charset=UTF-8');
    return { text: body.toString() };
  }
  if (body instanceof ArrayBuffer) return { base64: Buffer.from(body).toString('base64') };
  if (ArrayBuffer.isView(body))
    return {
      base64: Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('base64'),
    };
  throw new TypeError(
    'ctx.net.fetch sends a string, URLSearchParams, ArrayBuffer or typed array body.',
  );
}

/**
 * The op's answer as a `Response`; `url` is the final URL after redirects.
 * @param {NetFetchOutput} output
 * @returns {Response}
 */
function responseOf(output) {
  const bytes = Buffer.from(output.bodyBase64, 'base64');
  const response = new Response(NULL_BODY_STATUSES.has(output.status) ? null : bytes, {
    status: output.status,
    headers: output.headers,
  });
  Object.defineProperty(response, 'url', { value: output.url, enumerable: true });
  return response;
}

/**
 * `ctx.net.fetch`: one request through the service. It rejects with the op's failure
 * (`app_capability_denied` for a host the app does not name or the user refused, `upstream_failed`
 * for a network error, `payload_too_large` past 2 MiB) or with `init.signal`'s reason.
 * @param {string | URL} url
 * @param {NetFetchInit} [init]
 * @returns {Promise<Response>}
 */
export async function netFetch(url, init = {}) {
  const method = (init.method ?? 'GET').toUpperCase();
  if (!METHODS.has(method)) throw new TypeError(`ctx.net.fetch does not send ${method} requests.`);
  const headers = new Headers(init.headers);
  const body = bodyOf(init.body, headers);
  const fields = Object.fromEntries(headers);
  /** @type {NetFetchInput} */
  const input = {
    url: url instanceof URL ? url.href : url,
    ...(method === 'GET'
      ? {}
      : { method: /** @type {NonNullable<NetFetchInput['method']>} */ (method) }),
    ...(Object.keys(fields).length ? { headers: fields } : {}),
    ...(body ? { body } : {}),
  };
  const output = /** @type {NetFetchOutput} */ (
    await capCall('net.fetch', input, init.signal ? { signal: init.signal } : {})
  );
  return responseOf(output);
}

/**
 * Replaces the global `fetch` of a runtime without direct network access with one that fails at
 * once and names the way out, instead of the sandbox's bare socket error. Runs before the entry
 * loads, so code that keeps a reference to `fetch` gets the guard too.
 */
export function guardFetch() {
  if (process.env.ATD_RUNTIME_NETWORK !== 'denied') return;
  const message =
    process.env.ATD_APP_ID === undefined
      ? 'Plugin runtimes have no direct network access. Use atd.net.fetch for the hosts the plugin declares for net.fetch in its plugin.json.'
      : 'App backends have no direct network access. Use ctx.net.fetch(url, init) for the hosts the app names under network.hosts in its atd-app.json.';
  globalThis.fetch = () => Promise.reject(new TypeError(message));
}
