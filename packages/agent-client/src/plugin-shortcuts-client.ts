import {
  parse,
  PluginShortcutListResponseSchema,
  type PluginShortcutDecisionRequest,
  type PluginShortcutListResponse,
} from '@atd/agent-contracts';
import { manageRequest } from './manage-request.js';
import type { AgentClientOptions } from './types.js';

/**
 * Plugin shortcut suggestions over `/v1/plugin-shortcuts` (agent-contracts plugin-shortcuts.ts).
 * Both calls answer every suggestion, validated against the contract schema.
 */

const list = (json: unknown) => parse(PluginShortcutListResponseSchema, json);

/** What each plugin command suggests and what the person decided about it. */
export function listPluginShortcuts(
  options: AgentClientOptions,
  fetchImpl?: typeof fetch,
): Promise<PluginShortcutListResponse> {
  return manageRequest(options, '/v1/plugin-shortcuts', 'GET', undefined, list, fetchImpl);
}

/** Accepts (registers) or declines one plugin command's suggested shortcut. */
export function decidePluginShortcut(
  options: AgentClientOptions,
  input: { commandId: string } & PluginShortcutDecisionRequest,
  fetchImpl?: typeof fetch,
): Promise<PluginShortcutListResponse> {
  return manageRequest(
    options,
    `/v1/plugin-shortcuts/${encodeURIComponent(input.commandId)}`,
    'POST',
    { decision: input.decision },
    list,
    fetchImpl,
  );
}
