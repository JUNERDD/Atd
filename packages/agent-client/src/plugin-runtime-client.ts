import {
  parse,
  PluginDetailSchema,
  PluginRuntimeStatusSchema,
  type PluginDetail,
  type PluginRuntimeStatus,
} from '@atd/agent-contracts';
import { manageRequest } from './manage-request.js';
import type { AgentClientOptions } from './types.js';

/**
 * The plugin page's runtime and development routes (cross-contracts C22–C24, C27): a runtime's
 * status, restarting or stopping it and withdrawing trust answer `PluginRuntimeStatus`; following
 * the source folder and reinstalling from it answer the plugin's `PluginDetail`. Granting trust
 * is shell-only, so it has no client here. Responses are validated against the contract.
 */

const runtimePath = (id: string) => `/v1/plugins/${encodeURIComponent(id)}/runtime`;
const developmentPath = (id: string) => `/v1/plugins/${encodeURIComponent(id)}/development`;
const status = (json: unknown) => parse(PluginRuntimeStatusSchema, json);
const detail = (json: unknown) => parse(PluginDetailSchema, json);

/** The runtime of a plugin that declares one; 404 for any other plugin. */
export function getPluginRuntime(
  options: AgentClientOptions,
  id: string,
  fetchImpl?: typeof fetch,
): Promise<PluginRuntimeStatus> {
  return manageRequest(options, runtimePath(id), 'GET', undefined, status, fetchImpl);
}

/** Stops its processes and clears the failure circuit; a resident starts again at once. */
export function restartPluginRuntime(
  options: AgentClientOptions,
  id: string,
  fetchImpl?: typeof fetch,
): Promise<PluginRuntimeStatus> {
  return manageRequest(options, `${runtimePath(id)}/restart`, 'POST', undefined, status, fetchImpl);
}

/** Ends its processes now; it starts again when something next needs it. */
export function stopPluginRuntime(
  options: AgentClientOptions,
  id: string,
  fetchImpl?: typeof fetch,
): Promise<PluginRuntimeStatus> {
  return manageRequest(options, `${runtimePath(id)}/stop`, 'POST', undefined, status, fetchImpl);
}

/** Withdraws trust: trusted processes stop and the runtime runs sandboxed from now on. */
export function withdrawPluginTrust(
  options: AgentClientOptions,
  id: string,
  fetchImpl?: typeof fetch,
): Promise<PluginRuntimeStatus> {
  return manageRequest(options, `${runtimePath(id)}/trust`, 'DELETE', undefined, status, fetchImpl);
}

/** Follows the local source folder (reinstalling on changes) or stops following it. */
export function setPluginDevelopment(
  options: AgentClientOptions,
  input: { id: string; follow: boolean },
  fetchImpl?: typeof fetch,
): Promise<PluginDetail> {
  return manageRequest(
    options,
    developmentPath(input.id),
    'PUT',
    { follow: input.follow },
    detail,
    fetchImpl,
  );
}

/**
 * Reinstalls from the source folder now and answers once the attempt settled: a failure keeps the
 * running revision and is recorded in `development.failure`.
 */
export function reinstallPluginDevelopment(
  options: AgentClientOptions,
  id: string,
  fetchImpl?: typeof fetch,
): Promise<PluginDetail> {
  return manageRequest(
    options,
    `${developmentPath(id)}/reinstall`,
    'POST',
    undefined,
    detail,
    fetchImpl,
  );
}
