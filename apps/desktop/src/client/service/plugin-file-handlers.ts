import {
  listPluginFileHandlers,
  sendFilesToPlugin,
  type AgentClientOptions,
} from '@atd/agent-client';
import {
  PluginFileHandlerSchema,
  PluginFileHandoffRequestSchema,
  PluginIdSchema,
  type PluginFileHandoffRequest,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';

/**
 * File hand-off actions of the service bridge (agent-contracts plugin-file-handlers.ts): which
 * plugin triggers take opened files, and sending a composer attachment to one of them. The
 * contract schemas bound the plugin id, trigger name and resource ids before they reach a URL.
 */
export const PluginFileHandlerRequestSchema = Type.Union([
  Type.Object({ action: Type.Literal('pluginFileHandlers') }, { additionalProperties: false }),
  Type.Object(
    {
      action: Type.Literal('pluginFileHandoff'),
      id: PluginIdSchema,
      trigger: PluginFileHandlerSchema.properties.trigger,
      resourceIds: PluginFileHandoffRequestSchema.properties.resourceIds,
    },
    { additionalProperties: false },
  ),
]);
export type PluginFileHandlerRequest = Static<typeof PluginFileHandlerRequestSchema>;

/**
 * The file hand-off half of the service bridge. Answers cross the bridge as plain data, so the
 * renderer validates them against the contract schemas.
 */
export interface ServicePluginFileHandlerBridge {
  /** `PluginFileHandlerList`: the `fileOpen` triggers of enabled plugins and their MIME types. */
  pluginFileHandlers: () => Promise<unknown>;
  /** Hands shared attachments to one trigger; answers `PluginFileHandoffResponse`. */
  sendFilesToPlugin: (
    input: { id: string; trigger: string } & PluginFileHandoffRequest,
  ) => Promise<unknown>;
}

/** The file hand-off bridge methods over the service bridge's transport. */
export function pluginFileHandlerBridge(
  invoke: (request: PluginFileHandlerRequest) => Promise<unknown>,
): ServicePluginFileHandlerBridge {
  return {
    pluginFileHandlers: () => invoke({ action: 'pluginFileHandlers' }),
    sendFilesToPlugin: (input) => invoke({ action: 'pluginFileHandoff', ...input }),
  };
}

/** Runs one validated file hand-off action against the service. */
export function handlePluginFileHandlerRequest(
  options: AgentClientOptions,
  request: PluginFileHandlerRequest,
): Promise<unknown> {
  switch (request.action) {
    case 'pluginFileHandlers':
      return listPluginFileHandlers(options);
    case 'pluginFileHandoff':
      return sendFilesToPlugin(options, {
        id: request.id,
        trigger: request.trigger,
        resourceIds: request.resourceIds,
      });
    default: {
      const _exhaustive: never = request;
      throw new Error(`Unsupported file hand-off action: ${JSON.stringify(_exhaustive)}`);
    }
  }
}
