import { parse, PluginThemesResponseSchema, type PluginThemesResponse } from '@atd/agent-contracts';
import { manageRequest } from './manage-request.js';
import type { AgentClientOptions } from './types.js';

/**
 * The installed plugin themes (`GET /v1/plugin-themes`): the offered ones with their definitions
 * and the ones that cannot apply, with why. The list changes with the `extensions` invalidation.
 */
export function getPluginThemes(
  options: AgentClientOptions,
  fetchImpl?: typeof fetch,
): Promise<PluginThemesResponse> {
  return manageRequest(
    options,
    '/v1/plugin-themes',
    'GET',
    undefined,
    (json) => parse(PluginThemesResponseSchema, json),
    fetchImpl,
  );
}
