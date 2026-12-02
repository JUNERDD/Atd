import { ItemNameSchema } from '@atd/plugin-kit/model';
import { Type, type Static } from 'typebox';
import { AppEventChannelSchema } from './apps.js';
import { CapabilityRemedySchema } from './capabilities.js';
import { Identifier } from './identifiers.js';
import { PLUGIN_THEME_TOKENS } from './plugin-theme.js';
import { PluginRevisionSchema } from './plugin-revisions.js';
import {
  PluginSurfaceApiTargetSchema,
  PluginSurfaceCapabilityTargetSchema,
} from './plugin-surfaces.js';
import { PluginOpenContextSchema } from './plugin-ui-targets.js';
import { PluginIdSchema } from './plugins.js';
import { ServiceToolStatusSchema } from './snapshot.js';
import { ViewErrorCode, ViewMethod } from './view-protocol.js';
import { VIEW_MESSAGE_MAX } from './views.js';

/**
 * The plugin surface protocol (decision C36): JSON-RPC 2.0 over `postMessage` between an embedded
 * plugin document and the renderer page that frames it. The handshake, host context changes and
 * error reports are the view protocol's (`ViewMethod`, `VIEW_PROTOCOL_VERSION`, the
 * `ViewInboundSchema` envelope); `atd/plugin/…` methods carry the rest. The host accepts only
 * messages whose `source` is its frame's window, nothing but `initialize` before the handshake,
 * and gesture requests (`agent.message` and other gesture ops, open-link, message) only while the
 * user is engaged with the frame. Failed requests answer `{code: ViewErrorCode.refused, message,
 * data: PluginSurfaceErrorData}`.
 */
export const PluginSurfaceMethod = {
  initialize: ViewMethod.initialize,
  initialized: ViewMethod.initialized,
  hostContextChanged: ViewMethod.hostContextChanged,
  error: ViewMethod.error,
  /** Host → surface notification: a channel's new value, or host data when `channel` is null. */
  data: 'atd/plugin/data',
  /** Surface → host notification naming the channels it follows; each replaces the last. */
  subscribe: 'atd/plugin/subscribe',
  /** Surface → host request: a capability op or runtime `api` function; result `{value}`. */
  invoke: 'atd/plugin/invoke',
  /** Surface → host notification: data for the runtime's `surface` event. */
  send: 'atd/plugin/send',
  /** Surface → host notification with its content size; the host clamps it per type. */
  resize: 'atd/plugin/resize',
  /** Surface → host request to open an http(s) link in the browser. */
  openLink: 'atd/plugin/open-link',
  /** Surface → host request to close the overlay that shows it; refused for other types. */
  close: 'atd/plugin/close',
  /** Surface → host request to send the user's message; the host picks the task. */
  message: 'atd/plugin/message',
} as const;

/** The `data` of a refused request: the service's error code and what the user can do. */
export const PluginSurfaceErrorDataSchema = Type.Object(
  {
    code: Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_.-]+$' }),
    remedy: Type.Optional(CapabilityRemedySchema),
  },
  { additionalProperties: false },
);
export type PluginSurfaceErrorData = Static<typeof PluginSurfaceErrorDataSchema>;
export const PLUGIN_SURFACE_REFUSED = ViewErrorCode.refused;

/** Most channels one `subscribe` names. */
export const PLUGIN_SURFACE_CHANNELS_MAX = 16;
/** Largest tool renderer `context`: UTF-8 bytes of its JSON text (`jsonByteLength`). */
export const PLUGIN_SURFACE_TOOL_CONTEXT_MAX_BYTES = 65_536;

export const PluginSurfaceDataParamsSchema = Type.Object(
  {
    channel: Type.Union([AppEventChannelSchema, Type.Null()]),
    data: Type.Unknown(),
    seq: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type PluginSurfaceDataParams = Static<typeof PluginSurfaceDataParamsSchema>;

export const PluginSurfaceSubscribeParamsSchema = Type.Object(
  { channels: Type.Array(AppEventChannelSchema, { maxItems: PLUGIN_SURFACE_CHANNELS_MAX }) },
  { additionalProperties: false },
);

/** `send` is a notification of its own, so `invoke` reaches only ops and `api` functions. */
export const PluginSurfaceInvokeParamsSchema = Type.Object(
  {
    target: Type.Union([PluginSurfaceCapabilityTargetSchema, PluginSurfaceApiTargetSchema]),
    input: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: false },
);
export type PluginSurfaceInvokeParams = Static<typeof PluginSurfaceInvokeParamsSchema>;

export const PluginSurfaceSendParamsSchema = Type.Object(
  { data: Type.Unknown() },
  { additionalProperties: false },
);

export const PluginSurfaceResizeParamsSchema = Type.Object(
  {
    height: Type.Number({ minimum: 0 }),
    width: Type.Optional(Type.Number({ minimum: 0 })),
  },
  { additionalProperties: false },
);

export const PluginSurfaceOpenLinkParamsSchema = Type.Object(
  { url: Type.String({ minLength: 1, maxLength: 2048 }) },
  { additionalProperties: false },
);

export const PluginSurfaceCloseParamsSchema = Type.Object({}, { additionalProperties: false });

export const PluginSurfaceMessageParamsSchema = Type.Object(
  { text: Type.String({ minLength: 1, maxLength: VIEW_MESSAGE_MAX }) },
  { additionalProperties: false },
);

/**
 * The current computed value of each plugin-theme token (`PLUGIN_THEME_TOKENS`) in the host.
 * `Type.Enum` keeps the token tuple, so the static type is keyed by `PluginThemeToken`.
 */
export const PluginSurfaceTokensSchema = Type.Partial(
  Type.Record(Type.Enum(PLUGIN_THEME_TOKENS), Type.String({ maxLength: 256 })),
  { additionalProperties: false },
);
export type PluginSurfaceTokens = Static<typeof PluginSurfaceTokensSchema>;

/**
 * What the host shares at initialize and in `hostContextChanged`: a view's host context plus the
 * theme tokens, so a schema of its own (the view's is closed).
 */
export const PluginSurfaceHostContextSchema = Type.Object(
  {
    theme: Type.Union([Type.Literal('light'), Type.Literal('dark')]),
    /** BCP 47 language of the app UI, for example `en` or `zh-CN`. */
    locale: Type.String({ maxLength: 35 }),
    displayMode: Type.Union([Type.Literal('inline'), Type.Literal('fullscreen')]),
    platform: Type.Literal('desktop'),
    tokens: Type.Optional(PluginSurfaceTokensSchema),
  },
  { additionalProperties: false },
);
export type PluginSurfaceHostContext = Static<typeof PluginSurfaceHostContextSchema>;

/** One piece of a tool call's result, as MCP content: text, or a base64 image. */
export const PluginSurfaceToolContentSchema = Type.Union([
  Type.Object({ type: Type.Literal('text'), text: Type.String() }, { additionalProperties: false }),
  Type.Object(
    {
      type: Type.Literal('image'),
      data: Type.String(),
      mimeType: Type.String({ minLength: 1, maxLength: 128 }),
    },
    { additionalProperties: false },
  ),
]);

/** A tool renderer's call, at most `PLUGIN_SURFACE_TOOL_CONTEXT_MAX_BYTES`. */
export const PluginSurfaceToolContextSchema = Type.Object(
  {
    toolCallId: Type.String({ minLength: 1, maxLength: 256 }),
    /** A runtime tool's item name, or `<mcp server>/<tool>`. */
    tool: Type.String({ minLength: 1, maxLength: 257 }),
    input: Type.Unknown(),
    status: ServiceToolStatusSchema,
    isError: Type.Boolean(),
    content: Type.Array(PluginSurfaceToolContentSchema),
  },
  { additionalProperties: false },
);
export type PluginSurfaceToolContext = Static<typeof PluginSurfaceToolContextSchema>;

const Empty = Type.Object({}, { additionalProperties: false });

const atdFields = {
  pluginId: PluginIdSchema,
  surface: ItemNameSchema,
  revision: PluginRevisionSchema,
  /** The host's id for this mounted copy, which its invokes carry. */
  instance: Identifier,
  /** Host data when the surface mounts (a tool renderer's call), and its sequence number. */
  data: Type.Unknown(),
  seq: Type.Integer({ minimum: 0 }),
};

/** The initialize result's `atd` member: identity and context per embedded type. */
export const PluginSurfaceInitializeAtdSchema = Type.Union([
  Type.Object(
    { ...atdFields, type: Type.Literal('toolRenderer'), context: PluginSurfaceToolContextSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { ...atdFields, type: Type.Literal('overlay'), context: PluginOpenContextSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...atdFields,
      type: Type.Union([Type.Literal('settings'), Type.Literal('homeEmpty')]),
      context: Empty,
    },
    { additionalProperties: false },
  ),
]);
export type PluginSurfaceInitializeAtd = Static<typeof PluginSurfaceInitializeAtdSchema>;

/**
 * The host's `ui/initialize` result for a plugin document. `hostCapabilities.message` is false for
 * a settings surface, which cannot message the agent.
 */
export const PluginSurfaceInitializeResultSchema = Type.Object(
  {
    protocolVersion: Type.String({ maxLength: 32 }),
    hostInfo: Type.Object(
      { name: Type.String({ maxLength: 64 }), version: Type.String({ maxLength: 64 }) },
      { additionalProperties: false },
    ),
    hostCapabilities: Type.Object(
      { openLinks: Type.Boolean(), message: Type.Boolean() },
      { additionalProperties: false },
    ),
    hostContext: PluginSurfaceHostContextSchema,
    atd: PluginSurfaceInitializeAtdSchema,
  },
  { additionalProperties: false },
);
export type PluginSurfaceInitializeResult = Static<typeof PluginSurfaceInitializeResultSchema>;
