import {
  PLUGIN_SURFACE_REFUSED,
  VIEW_HEIGHT_MIN,
  VIEW_PROTOCOL_VERSION,
  type CapabilityRemedy,
  type EmbeddedSurfaceType,
  type PluginSurfaceHostContext,
  type PluginSurfaceInitializeAtd,
  type PluginSurfaceInitializeResult,
  type PluginSurfaceTokens,
  type ViewTheme,
} from '@atd/agent-contracts';
import type { RpcId, RpcOutbound } from '../../agent/generative-views/view-protocol';

/**
 * The host's side of the plugin surface protocol (`PluginSurfaceMethod`, decision C36) beyond the
 * JSON-RPC envelopes it shares with generative views (`view-protocol.ts`): the initialize answer,
 * the host context, refusals with their service code, and the frame heights per surface type.
 */

/** What the host posts to a surface: a view protocol envelope, or a refusal carrying its code. */
export type SurfaceOutbound =
  | RpcOutbound
  | {
      jsonrpc: '2.0';
      id: RpcId;
      error: { code: number; message: string; data: { code: string; remedy?: CapabilityRemedy } };
    };

/** The surface types a renderer page frames inline, at a height the surface reports. */
export type InlineSurfaceType = Exclude<EmbeddedSurfaceType, 'overlay'>;

/** As in `view-protocol.ts`: this host's implementation of the protocol, not the app's version. */
const HOST_INFO = { name: 'Atd', version: '1' };

/** The service's error codes take this shape (`PluginSurfaceErrorDataSchema`). */
const ERROR_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/** A refused request: the reason the user reads, and the code a surface can act on. */
export function surfaceRefusal(
  id: RpcId,
  message: string,
  code: string,
  remedy?: CapabilityRemedy,
): SurfaceOutbound {
  const data = {
    code: ERROR_CODE.test(code) ? code : 'refused',
    ...(remedy === undefined ? {} : { remedy }),
  };
  return { jsonrpc: '2.0', id, error: { code: PLUGIN_SURFACE_REFUSED, message, data } };
}

/**
 * The app's context as a surface sees it: an overlay fills the panel layer, every other embedded
 * type sits inline in its page; `tokens` are the theme's current values.
 */
export function surfaceHostContext(
  theme: ViewTheme,
  locale: string,
  type: EmbeddedSurfaceType,
  tokens: PluginSurfaceTokens,
): PluginSurfaceHostContext {
  const displayMode = type === 'overlay' ? 'fullscreen' : 'inline';
  return { theme, locale, displayMode, platform: 'desktop', tokens };
}

/**
 * The `ui/initialize` answer. A surface may open links wherever it shows, and message the agent
 * everywhere except in Settings, where nothing is in progress to message.
 */
export function surfaceInitializeResult(
  context: PluginSurfaceHostContext,
  atd: PluginSurfaceInitializeAtd,
): PluginSurfaceInitializeResult {
  return {
    protocolVersion: VIEW_PROTOCOL_VERSION,
    hostInfo: HOST_INFO,
    hostCapabilities: { openLinks: true, message: atd.type !== 'settings' },
    hostContext: context,
    atd,
  };
}

/**
 * The tallest frame per inline type. A tool renderer fills the card body's `lg` cap (320px) less
 * its 8px insets and the frame's hairline; Settings and the home leave room for their page around
 * it. A surface taller than its cap scrolls inside its own document. Until a surface reports its
 * height, its frame takes the default `surfaces.css` gives its type.
 */
const HEIGHT_MAX: Record<InlineSurfaceType, number> = {
  toolRenderer: 302,
  settings: 720,
  homeEmpty: 480,
};

/** A reported content height as the frame's: whole pixels within the type's range. */
export function surfaceHeight(type: InlineSurfaceType, reported: number): number {
  return Math.min(Math.max(Math.ceil(reported), VIEW_HEIGHT_MIN), HEIGHT_MAX[type]);
}
