import type { RuntimeErrors } from './requests.js';

/**
 * A plugin runtime request that failed, with the code its consumer (hooks, tools, commands,
 * triggers, views) reads: the runtime's own `{code, message}`, an IPC code (`cancelled`,
 * `timeout`, `payload_too_large`, `bad_response`), or one of the manager's:
 * - `runtime_unavailable`: not running and could not start (sandbox, spawn, `ready` timeout).
 * - `runtime_blocked`: the plugin is off, unreviewed or gone, or the revision is not available.
 * - `runtime_failed`: stopped after repeated failures; it starts again once the user restarts it,
 *   the plugin changes or the service restarts.
 * - `runtime_registry_mismatch`: it registered functions its manifest does not declare.
 * - `trust_required`: its trusted code changed since the user trusted it.
 */
export class RuntimeFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RuntimeFailure';
  }

  toWire(): { code: string; message: string } {
    return { code: this.code, message: this.message.slice(0, 4000) };
  }
}

export const PLUGIN_RUNTIME_ERRORS: RuntimeErrors = {
  label: 'The plugin runtime',
  unavailable: 'runtime_unavailable',
  failure: (code, message) => new RuntimeFailure(code, message),
};
