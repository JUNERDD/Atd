import {
  getUiContributions,
  sendPluginViewEvent,
  type AgentClientOptions,
} from '@atd/agent-client';
import {
  AppLanguageSchema,
  HostViewEventRequestSchema,
  HostViewEventResponseSchema,
  parse,
  PluginIdSchema,
  UiContributionsResponseSchema,
  type AppLanguage,
  type HostViewEventRequest,
  type HostViewEventResponse,
  type UiContributionsResponse,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';

/**
 * Plugin UI contributions over the service bridge (plugin-system plan T5, C35), part of
 * `ServiceRequestSchema`: the slots' merged entries, and the events of an open host view. Every
 * window reads them through the bridge; a `contributions` service event says to read the entries
 * again, and a `pluginViews` event names the plugin whose open views should refresh.
 */
export const PluginContributionRequestSchema = Type.Union([
  Type.Object(
    { action: Type.Literal('uiContributions'), lang: Type.Optional(AppLanguageSchema) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('pluginViewEvent'),
      pluginId: PluginIdSchema,
      view: Type.String({ minLength: 1, maxLength: 128 }),
      request: HostViewEventRequestSchema,
    },
    { additionalProperties: false },
  ),
]);
export type PluginContributionRequest = Static<typeof PluginContributionRequestSchema>;

/** The contribution half of the service bridge; answers are validated against the contracts. */
export interface ServicePluginContributionBridge {
  /** `GET /v1/ui/contributions` in `lang` (the service's language setting when absent). */
  uiContributions: (lang?: AppLanguage) => Promise<UiContributionsResponse>;
  /**
   * One event of an open host view; the plugin's answer, or `invalid` when it broke the view
   * limits. Rejects with the service's reason (the view is off, the runtime is blocked, timed out
   * after 30 s or failed). A view that closes ignores a late answer.
   */
  sendPluginViewEvent: (
    pluginId: string,
    view: string,
    request: HostViewEventRequest,
  ) => Promise<HostViewEventResponse>;
}

/** The contribution bridge methods over the service bridge's transport. */
export function pluginContributionBridge(
  invoke: (request: PluginContributionRequest) => Promise<unknown>,
): ServicePluginContributionBridge {
  return {
    uiContributions: (lang) =>
      invoke({ action: 'uiContributions', ...(lang === undefined ? {} : { lang }) }).then(
        (answer) => parse(UiContributionsResponseSchema, answer),
      ),
    sendPluginViewEvent: (pluginId, view, request) =>
      invoke({ action: 'pluginViewEvent', pluginId, view, request }).then((answer) =>
        parse(HostViewEventResponseSchema, answer),
      ),
  };
}

/** Runs one validated contribution request against the service. */
export function handlePluginContributionRequest(
  options: AgentClientOptions,
  request: PluginContributionRequest,
): Promise<unknown> {
  switch (request.action) {
    case 'uiContributions':
      return getUiContributions(options, request.lang);
    case 'pluginViewEvent':
      return sendPluginViewEvent(options, request.pluginId, request.view, request.request);
    default: {
      const _exhaustive: never = request;
      throw new Error(`Unsupported plugin contribution action: ${JSON.stringify(_exhaustive)}`);
    }
  }
}
