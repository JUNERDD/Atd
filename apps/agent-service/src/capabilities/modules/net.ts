import type { ModuleHost } from '../registry.js';
import { fetchHost, proxyFetch } from './net-fetch.js';

/**
 * The `net` module as the service hosts it: `net.fetch` for plugin runtimes, which have no
 * network of their own (D15), and plugin surfaces. `host` names the first host, which the broker
 * authorizes against the plugin's declared and reviewed hosts and its consent; every redirect
 * target is held to the same rule through the call's `allowsHost` before a request reaches it,
 * and the broker audits each host asked about.
 */
export function netModule(): ModuleHost<'net'> {
  return {
    ops: {
      'net.fetch': {
        host: (input) => fetchHost(input.url),
        run: async (input, { signal, allowsHost }) => proxyFetch(input, { signal, allowsHost }),
      },
    },
  };
}
