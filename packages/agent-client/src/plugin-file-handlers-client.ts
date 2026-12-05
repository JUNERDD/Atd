import {
  parse,
  PluginFileHandlerListSchema,
  PluginFileHandoffResponseSchema,
  type PluginFileHandlerList,
  type PluginFileHandoffRequest,
  type PluginFileHandoffResponse,
} from '@atd/agent-contracts';
import { manageRequest } from './manage-request.js';
import type { AgentClientOptions } from './types.js';

/**
 * Handing opened files to plugins (agent-contracts plugin-file-handlers.ts, decisions U5): the
 * `fileOpen` triggers of enabled plugins, and the hand-off of shared attachments to one of them.
 */

/** `GET /v1/plugin-file-handlers`; the list changes with the `extensions` invalidation. */
export function listPluginFileHandlers(
  options: AgentClientOptions,
  fetchImpl?: typeof fetch,
): Promise<PluginFileHandlerList> {
  return manageRequest(
    options,
    '/v1/plugin-file-handlers',
    'GET',
    undefined,
    (json) => parse(PluginFileHandlerListSchema, json),
    fetchImpl,
  );
}

/**
 * Hands these attachments to the plugin's trigger. A failure throws `AgentClientError` with the
 * plugin-runtime code (`runtime_blocked`, `trust_required`, ...) or `bad_request` / `conflict` for
 * a resource the trigger does not take.
 */
export function sendFilesToPlugin(
  options: AgentClientOptions,
  input: { id: string; trigger: string } & PluginFileHandoffRequest,
  fetchImpl?: typeof fetch,
): Promise<PluginFileHandoffResponse> {
  return manageRequest(
    options,
    `/v1/plugins/${encodeURIComponent(input.id)}/triggers/${encodeURIComponent(input.trigger)}/files`,
    'POST',
    { resourceIds: input.resourceIds },
    (json) => parse(PluginFileHandoffResponseSchema, json),
    fetchImpl,
  );
}
