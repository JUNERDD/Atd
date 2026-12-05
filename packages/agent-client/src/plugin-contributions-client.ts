import {
  HostViewEventResponseSchema,
  parse,
  StatusItemsResponseSchema,
  UiContributionsResponseSchema,
  type AppLanguage,
  type HostViewEventRequest,
  type HostViewEventResponse,
  type StatusItemsResponse,
  type UiContributionsResponse,
} from '@atd/agent-contracts';
import { manageRequest } from './manage-request.js';
import type { AgentClientOptions } from './types.js';

/**
 * The slots' merged built-in and plugin entries (`GET /v1/ui/contributions`), with plugin text in
 * `lang` (the service's language setting when absent). Read again on a `contributions`
 * invalidation.
 */
export function getUiContributions(
  options: AgentClientOptions,
  lang?: AppLanguage,
  fetchImpl?: typeof fetch,
): Promise<UiContributionsResponse> {
  const query = lang === undefined ? '' : `?lang=${encodeURIComponent(lang)}`;
  return manageRequest(
    options,
    `/v1/ui/contributions${query}`,
    'GET',
    undefined,
    (json) => parse(UiContributionsResponseSchema, json),
    fetchImpl,
  );
}

/** Every enabled plugin's menu bar item (`GET /v1/status-items`); read again on `statusItems`. */
export function getStatusItems(
  options: AgentClientOptions,
  fetchImpl?: typeof fetch,
): Promise<StatusItemsResponse> {
  return manageRequest(
    options,
    '/v1/status-items',
    'GET',
    undefined,
    (json) => parse(StatusItemsResponseSchema, json),
    fetchImpl,
  );
}

/**
 * One event of an open host view (`POST /v1/plugins/:id/views/:view/events`): its plugin's answer,
 * or `invalid` when the answer broke the view limits. Aborting `signal` aborts the plugin's call;
 * the service gives up after 30 s on its own.
 */
export function sendPluginViewEvent(
  options: AgentClientOptions,
  pluginId: string,
  view: string,
  request: HostViewEventRequest,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<HostViewEventResponse> {
  return manageRequest(
    options,
    `/v1/plugins/${encodeURIComponent(pluginId)}/views/${encodeURIComponent(view)}/events`,
    'POST',
    request,
    (json) => parse(HostViewEventResponseSchema, json),
    fetchImpl,
    signal,
  );
}
