import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  PluginSurfaceMethod,
  PluginSurfaceResizeParamsSchema,
  PluginSurfaceSubscribeParamsSchema,
  ViewErrorCode,
  ViewErrorParamsSchema,
  ViewInitializeParamsSchema,
  type PluginOpenContext,
  type PluginSurfaceHostContext,
  type PluginSurfaceInitializeAtd,
  type PluginSurfaceTokens,
  type PluginSurfaceToolContext,
  type ViewTheme,
} from '@atd/agent-contracts';
import i18n from '../../../i18n';
import {
  paramsOf,
  parseInbound,
  rpcError,
  rpcNotification,
  rpcResult,
} from '../../agent/generative-views/view-protocol';
import { handshakeClock } from '../../agent/generative-views/use-view-host';
import { watchEngagement } from '../../agent/generative-views/view-requests';
import { followChannels } from './surface-channels';
import {
  surfaceHeight,
  surfaceHostContext,
  surfaceInitializeResult,
  surfaceRefusal,
  type SurfaceOutbound,
} from './surface-protocol';
import {
  answerInvoke,
  answerMessage,
  answerOpenLink,
  forwardSend,
  type MessageTarget,
  type SurfaceScope,
} from './surface-requests';

/**
 * Where an embedded surface shows, with what the host knows there: a tool renderer's call and the
 * task of its transcript (null outside one), an overlay's open context, the panel's current task
 * and its way out, or nothing more for Settings. Where a message may start a task (the home, an
 * overlay while the panel shows none), `onOpenTask` shows that task as the panel shows any other.
 */
export type SurfacePlacement =
  | { type: 'toolRenderer'; context: PluginSurfaceToolContext; taskId: string | null }
  | {
      type: 'overlay';
      context: PluginOpenContext;
      taskId: string | null;
      onClose: () => void;
      onOpenTask: (taskId: string) => void;
    }
  | { type: 'settings' }
  | { type: 'homeEmpty'; onOpenTask: (taskId: string) => void };

/** The task `agent.message` reaches from a placement (C36); the surface never names one. */
function messageTarget(placement: SurfacePlacement): MessageTarget {
  switch (placement.type) {
    case 'toolRenderer':
      return placement.taskId ? { kind: 'task', taskId: placement.taskId } : { kind: 'none' };
    case 'overlay':
      return placement.taskId
        ? { kind: 'task', taskId: placement.taskId }
        : { kind: 'new', open: placement.onOpenTask };
    case 'settings':
      return { kind: 'none' };
    case 'homeEmpty':
      return { kind: 'new', open: placement.onOpenTask };
  }
}

/** The host data a placement starts with: a tool renderer's call, nothing elsewhere. */
function hostData(placement: SurfacePlacement): unknown {
  return placement.type === 'toolRenderer' ? placement.context : null;
}

interface Identity {
  pluginId: string;
  surface: string;
  revision: string;
  instance: string;
}

function initializeAtd(
  identity: Identity,
  placement: SurfacePlacement,
): PluginSurfaceInitializeAtd {
  const base = { ...identity, data: hostData(placement), seq: 0 };
  switch (placement.type) {
    case 'toolRenderer':
      return { ...base, type: 'toolRenderer', context: placement.context };
    case 'overlay':
      return { ...base, type: 'overlay', context: placement.context };
    case 'settings':
    case 'homeEmpty':
      return { ...base, type: placement.type, context: {} };
  }
}

export interface SurfaceHostInputs {
  pluginId: string;
  surface: string;
  /** The revision the frame's document belongs to; fixed for the mount. */
  revision: string;
  /** Its type is fixed for the mount; what it carries is read as each message arrives. */
  placement: SurfacePlacement;
  theme: ViewTheme;
  locale: string;
  tokens: PluginSurfaceTokens;
  /** The frame cannot show its surface: it took too long, or its document changed. */
  onLost: () => void;
}

/**
 * The host side of one mounted plugin surface frame (`PluginSurfaceMethod`): it accepts messages
 * only from the frame's own window and nothing but `ui/initialize` before answering it, with the
 * app's context, the theme's tokens and the mount's identity, which it takes from the element and
 * never from the surface. A second `initialize` or a second load of the frame means another
 * document is in it: the session drops (nothing more is answered, pushed or accepted) and the
 * surface reads as lost, as it does after `HANDSHAKE_MS` on screen without `initialized`. The
 * frame shows once the surface is initialized; an inline type takes the height it reports,
 * clamped per type, and an overlay fills its layer. Later on the host pushes a tool renderer's
 * changed call, the channels the surface follows, and theme, language or token changes.
 */
export function usePluginSurfaceHost(
  frameRef: RefObject<HTMLIFrameElement | null>,
  inputs: SurfaceHostInputs,
): { ready: boolean } {
  const [ready, setReady] = useState(false);
  // The inputs as of the latest render, for messages that arrive between renders.
  const latest = useRef(inputs);
  useLayoutEffect(() => {
    latest.current = inputs;
  });
  // What the surface was told, from the handshake's answer on.
  const told = useRef<{ context: PluginSurfaceHostContext; data: unknown; seq: number } | null>(
    null,
  );

  // Attached in the commit that inserts the frame, so no message or load of it can come first.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const { pluginId, surface, revision, placement } = latest.current;
    const type = placement.type;
    const identity: Identity = { pluginId, surface, revision, instance: crypto.randomUUID() };
    const engagement = watchEngagement(frame);
    let handshakes = 0;
    let loads = 0;
    let dropped = false;
    const post = (message: SurfaceOutbound) => {
      if (!dropped) frame.contentWindow?.postMessage(message, '*');
    };
    const channels = followChannels(pluginId, (params) =>
      post(rpcNotification(PluginSurfaceMethod.data, params)),
    );
    const drop = () => {
      dropped = true;
      told.current = null;
      stopClock();
      channels.stop();
      latest.current.onLost();
    };
    const stopClock = handshakeClock(frame, drop);
    const scope = (): SurfaceScope => ({
      ...identity,
      messageTarget: messageTarget(latest.current.placement),
      engaged: engagement.engaged(),
    });
    const onLoad = () => {
      loads += 1;
      if (loads > 1 && !dropped) drop();
    };
    const onMessage = (event: MessageEvent) => {
      if (dropped || event.source === null || event.source !== frame.contentWindow) return;
      const message = parseInbound(event.data);
      if (!message) return;
      const { id, method, params } = message;
      if (method === PluginSurfaceMethod.initialize) {
        handshakes += 1;
        if (handshakes > 1) return drop();
        if (id === undefined) return;
        if (!paramsOf(ViewInitializeParamsSchema, params))
          return post(rpcError(id, ViewErrorCode.invalidParams, 'Expected a protocolVersion.'));
        const { theme, locale, tokens } = latest.current;
        const context = surfaceHostContext(theme, locale, type, tokens);
        const current = latest.current.placement;
        told.current = { context, data: hostData(current), seq: 0 };
        return post(
          rpcResult(id, surfaceInitializeResult(context, initializeAtd(identity, current))),
        );
      }
      if (!told.current) return;
      switch (method) {
        case PluginSurfaceMethod.initialized:
          stopClock();
          setReady(true);
          return;
        case PluginSurfaceMethod.error: {
          const reported = paramsOf(ViewErrorParamsSchema, params);
          if (reported) console.warn(`Plugin surface ${pluginId}/${surface}:`, reported.message);
          return;
        }
        case PluginSurfaceMethod.subscribe: {
          const subscription = paramsOf(PluginSurfaceSubscribeParamsSchema, params);
          if (subscription) channels.subscribe(subscription.channels);
          return;
        }
        case PluginSurfaceMethod.resize: {
          const size = paramsOf(PluginSurfaceResizeParamsSchema, params);
          // Set on the element rather than rendered, so a surface that animates its height
          // re-renders nothing around it; an overlay fills its layer instead.
          if (size && type !== 'overlay')
            frame.style.height = `${surfaceHeight(type, size.height)}px`;
          return;
        }
        case PluginSurfaceMethod.send:
          forwardSend(params, scope());
          return;
        case PluginSurfaceMethod.invoke:
        case PluginSurfaceMethod.message:
        case PluginSurfaceMethod.openLink: {
          if (id === undefined) return;
          const answer =
            method === PluginSurfaceMethod.invoke
              ? answerInvoke
              : method === PluginSurfaceMethod.message
                ? answerMessage
                : answerOpenLink;
          void answer(id, params, scope()).then(post);
          return;
        }
        case PluginSurfaceMethod.close: {
          const shown = latest.current.placement;
          if (shown.type === 'overlay') {
            if (id !== undefined) post(rpcResult(id, {}));
            shown.onClose();
          } else if (id !== undefined) {
            post(surfaceRefusal(id, i18n.t('plugins:surface.refused.close'), 'notOverlay'));
          }
          return;
        }
        default:
          if (id !== undefined)
            post(rpcError(id, ViewErrorCode.methodNotFound, `Unknown method: ${method}`));
      }
    };
    frame.addEventListener('load', onLoad);
    window.addEventListener('message', onMessage);
    return () => {
      frame.removeEventListener('load', onLoad);
      window.removeEventListener('message', onMessage);
      stopClock();
      channels.stop();
      engagement.stop();
    };
  }, [frameRef]);

  const { placement, theme, locale, tokens } = inputs;
  const type = placement.type;
  const data = hostData(placement);
  useEffect(() => {
    const said = told.current;
    if (!said || data === said.data) return;
    const seq = said.seq + 1;
    told.current = { ...said, data, seq };
    const params = { channel: null, data, seq };
    frameRef.current?.contentWindow?.postMessage(
      rpcNotification(PluginSurfaceMethod.data, params),
      '*',
    );
  }, [frameRef, data]);
  useEffect(() => {
    const said = told.current;
    if (!said) return;
    const context = surfaceHostContext(theme, locale, type, tokens);
    if (JSON.stringify(context) === JSON.stringify(said.context)) return;
    told.current = { ...said, context };
    const message = rpcNotification(PluginSurfaceMethod.hostContextChanged, context);
    frameRef.current?.contentWindow?.postMessage(message, '*');
  }, [frameRef, theme, locale, tokens, type]);

  return { ready };
}
