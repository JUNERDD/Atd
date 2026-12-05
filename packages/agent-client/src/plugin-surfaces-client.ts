import {
  parse,
  PluginChannelReadSchema,
  PluginSurfaceDescriptionSchema,
  PluginSurfaceInvokeResponseSchema,
  type PluginChannelRead,
  type PluginSurfaceDescription,
  type PluginSurfaceInvokeRequest,
  type PluginSurfaceInvokeResponse,
} from '@atd/agent-contracts';
import { manageRequest } from './manage-request.js';
import type { AgentClientOptions } from './types.js';

/** `/v1/plugins/:id/surfaces/:surface`, each id one encoded segment. */
function surfacePath(pluginId: string, surface: string): string {
  return `/v1/plugins/${encodeURIComponent(pluginId)}/surfaces/${encodeURIComponent(surface)}`;
}

/**
 * Whether a plugin's embedded surface can be shown, and which revision to frame
 * (`GET …/surfaces/:surface/describe`): the active revision, or `revision` when given (a tool
 * call's). Mount the document only for `ready`.
 */
export function describePluginSurface(
  options: AgentClientOptions,
  pluginId: string,
  surface: string,
  revision?: string,
  fetchImpl?: typeof fetch,
): Promise<PluginSurfaceDescription> {
  const query = revision === undefined ? '' : `?revision=${encodeURIComponent(revision)}`;
  return manageRequest(
    options,
    `${surfacePath(pluginId, surface)}/describe${query}`,
    'GET',
    undefined,
    (json) => parse(PluginSurfaceDescriptionSchema, json),
    fetchImpl,
  );
}

/**
 * A surface's capability op, runtime `api` call or `send` (`POST …/surfaces/:surface/invoke`).
 * The service names the caller from the path; aborting `signal` abandons the call.
 */
export function invokePluginSurface(
  options: AgentClientOptions,
  pluginId: string,
  surface: string,
  request: PluginSurfaceInvokeRequest,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<PluginSurfaceInvokeResponse> {
  return manageRequest(
    options,
    `${surfacePath(pluginId, surface)}/invoke`,
    'POST',
    request,
    (json) => parse(PluginSurfaceInvokeResponseSchema, json),
    fetchImpl,
    signal,
  );
}

/**
 * A plugin channel's last value and its sequence number (`GET /v1/plugins/:id/channels/:channel`),
 * read again after an `invalidate {scope: 'pluginSurfaces'}` naming the channel.
 */
export function readPluginSurfaceChannel(
  options: AgentClientOptions,
  pluginId: string,
  channel: string,
  fetchImpl?: typeof fetch,
): Promise<PluginChannelRead> {
  return manageRequest(
    options,
    `/v1/plugins/${encodeURIComponent(pluginId)}/channels/${encodeURIComponent(channel)}`,
    'GET',
    undefined,
    (json) => parse(PluginChannelReadSchema, json),
    fetchImpl,
  );
}
