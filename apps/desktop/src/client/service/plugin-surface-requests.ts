import {
  describePluginSurface,
  invokePluginSurface,
  readPluginSurfaceChannel,
  type AgentClientOptions,
} from '@atd/agent-client';
import {
  AppEventChannelSchema,
  parse,
  PluginChannelReadSchema,
  PluginIdSchema,
  PluginRevisionSchema,
  PluginSurfaceDescriptionSchema,
  PluginSurfaceInvokeRequestSchema,
  PluginSurfaceInvokeResponseSchema,
  type PluginChannelRead,
  type PluginSurfaceDescription,
  type PluginSurfaceInvokeRequest,
  type PluginSurfaceInvokeResponse,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';

/**
 * Plugin surfaces over the service bridge (plugin-system plan T6, C36), part of
 * `ServiceRequestSchema`: whether an embedded surface can be shown, its invokes, and its plugin's
 * channel values. A `pluginSurfaces` service event names the channel to read again.
 */
const SurfaceName = Type.String({ minLength: 1, maxLength: 128 });

export const PluginSurfaceRequestSchema = Type.Union([
  Type.Object(
    {
      action: Type.Literal('pluginSurfaceDescribe'),
      pluginId: PluginIdSchema,
      surface: SurfaceName,
      revision: Type.Optional(PluginRevisionSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('pluginSurfaceInvoke'),
      pluginId: PluginIdSchema,
      surface: SurfaceName,
      request: PluginSurfaceInvokeRequestSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('pluginChannelRead'),
      pluginId: PluginIdSchema,
      channel: AppEventChannelSchema,
    },
    { additionalProperties: false },
  ),
]);
export type PluginSurfaceRequest = Static<typeof PluginSurfaceRequestSchema>;

/** The surface half of the service bridge; answers are validated against the contracts. */
export interface ServicePluginSurfaceBridge {
  /** The surface's state and revision; `revision` asks about that one instead of the active. */
  describePluginSurface: (
    pluginId: string,
    surface: string,
    revision?: string,
  ) => Promise<PluginSurfaceDescription>;
  /**
   * A capability op, runtime `api` call or `send` for a mounted surface. Rejects with the
   * service's reason (denied, unavailable, the runtime failed or timed out).
   */
  invokePluginSurface: (
    pluginId: string,
    surface: string,
    request: PluginSurfaceInvokeRequest,
  ) => Promise<PluginSurfaceInvokeResponse>;
  /** A channel's last value and sequence number. */
  readPluginSurfaceChannel: (pluginId: string, channel: string) => Promise<PluginChannelRead>;
}

/** The surface bridge methods over the service bridge's transport. */
export function pluginSurfaceBridge(
  invoke: (request: PluginSurfaceRequest) => Promise<unknown>,
): ServicePluginSurfaceBridge {
  return {
    describePluginSurface: (pluginId, surface, revision) =>
      invoke({
        action: 'pluginSurfaceDescribe',
        pluginId,
        surface,
        ...(revision === undefined ? {} : { revision }),
      }).then((answer) => parse(PluginSurfaceDescriptionSchema, answer)),
    invokePluginSurface: (pluginId, surface, request) =>
      invoke({ action: 'pluginSurfaceInvoke', pluginId, surface, request }).then((answer) =>
        parse(PluginSurfaceInvokeResponseSchema, answer),
      ),
    readPluginSurfaceChannel: (pluginId, channel) =>
      invoke({ action: 'pluginChannelRead', pluginId, channel }).then((answer) =>
        parse(PluginChannelReadSchema, answer),
      ),
  };
}

/** Runs one validated surface request against the service. */
export function handlePluginSurfaceRequest(
  options: AgentClientOptions,
  request: PluginSurfaceRequest,
): Promise<unknown> {
  switch (request.action) {
    case 'pluginSurfaceDescribe':
      return describePluginSurface(options, request.pluginId, request.surface, request.revision);
    case 'pluginSurfaceInvoke':
      return invokePluginSurface(options, request.pluginId, request.surface, request.request);
    case 'pluginChannelRead':
      return readPluginSurfaceChannel(options, request.pluginId, request.channel);
    default: {
      const _exhaustive: never = request;
      throw new Error(`Unsupported plugin surface action: ${JSON.stringify(_exhaustive)}`);
    }
  }
}
