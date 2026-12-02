import {
  AgentTaskRefSchema,
  capabilityTierOf,
  PluginSurfaceInvokeParamsSchema,
  PluginSurfaceMessageParamsSchema,
  PluginSurfaceOpenLinkParamsSchema,
  PluginSurfaceSendParamsSchema,
  ViewErrorCode,
  type PluginSurfaceInvokeRequest,
} from '@atd/agent-contracts';
import i18n from '../../../i18n';
import { messageOf } from '../../../lib/errors';
import {
  paramsOf,
  rpcError,
  rpcResult,
  webLink,
  type RpcId,
} from '../../agent/generative-views/view-protocol';
import { admit, type Refusal } from '../../agent/generative-views/view-requests';
import { agentApi } from '../../agent/use-agent';
import { surfaceRefusal, type SurfaceOutbound } from './surface-protocol';

/**
 * What a mounted surface may ask of the host beyond its handshake: capability ops and runtime
 * `api` functions (`invoke`), data for its runtime (`send`), a message to the agent and a web link
 * in the browser. Gesture requests (a gesture-tier op, `agent.message`, a message, a link) need
 * the user engaged with the frame and keep to a rate per mounted copy, as a view's window does
 * (`view-requests.ts`); the service checks the plugin's permissions on top.
 */

/** The op that sends the user's message to the agent; the host names the task (C36). */
const AGENT_MESSAGE = 'agent.message';

/**
 * Where a surface's message goes: the task its transcript shows, a new task (the home, or an
 * overlay while no task is shown) that `open` then shows, or nowhere (Settings, or a transcript
 * outside a task).
 */
export type MessageTarget =
  | { kind: 'task'; taskId: string }
  | { kind: 'new'; open: (taskId: string) => void }
  | { kind: 'none' };

/** The mounted copy a request came from, read when it arrived. */
export interface SurfaceScope {
  pluginId: string;
  surface: string;
  revision: string;
  instance: string;
  messageTarget: MessageTarget;
  /** Whether the user was engaged with the frame when the request arrived. */
  engaged: boolean;
}

/**
 * Accepts a gesture through the views' rate gate (`view-requests.ts`): all of one mounted copy's
 * gestures share one gate, keyed by its instance.
 */
function admitGesture(scope: SurfaceScope): Refusal | null {
  return admit(`${scope.instance} gesture`, scope.engaged, Date.now());
}

function refuse(id: RpcId, refusal: Refusal): SurfaceOutbound {
  return surfaceRefusal(id, i18n.t(`plugins:surface.refused.${refusal}`), refusal);
}

/** A rejection's service code (`AgentClientError.code`), or a generic one. */
function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : 'failed';
}

function surfaceBridge() {
  const bridge = window.desktop?.service;
  if (!bridge) throw new Error(i18n.t('panel:errors.openDesktopApp'));
  return bridge;
}

type HostInvoke = Omit<PluginSurfaceInvokeRequest, 'instance' | 'revision'>;

/** Invokes for the mounted copy, which the service knows by its instance and revision. */
async function call(scope: SurfaceScope, request: HostInvoke): Promise<unknown> {
  const answer = await surfaceBridge().invokePluginSurface(scope.pluginId, scope.surface, {
    instance: scope.instance,
    revision: scope.revision,
    ...request,
  });
  return answer.value;
}

async function invoke(id: RpcId, scope: SurfaceScope, request: HostInvoke) {
  try {
    return rpcResult(id, { value: await call(scope, request) });
  } catch (error) {
    return surfaceRefusal(id, messageOf(error), errorCode(error));
  }
}

/**
 * `agent.message` with the host's task, or a refusal where the surface cannot message. The
 * service answers with the task and run (`AgentTaskRef`); a message that started a task opens it
 * in the panel, and the surface gets `answer`, never the ref (its `atd.message()` resolves to
 * nothing).
 */
async function messageAgent(
  id: RpcId,
  scope: SurfaceScope,
  input: unknown,
  answer: object,
): Promise<SurfaceOutbound> {
  const target = scope.messageTarget;
  if (target.kind === 'none')
    return surfaceRefusal(id, i18n.t('plugins:surface.refused.message'), 'messageUnavailable');
  try {
    const value = await call(scope, {
      target: { kind: 'capability', op: AGENT_MESSAGE },
      input,
      ...(target.kind === 'task' ? { context: { taskId: target.taskId } } : {}),
    });
    if (target.kind === 'new') {
      const started = paramsOf(AgentTaskRefSchema, value);
      if (started) target.open(started.taskId);
    }
    return rpcResult(id, answer);
  } catch (error) {
    return surfaceRefusal(id, messageOf(error), errorCode(error));
  }
}

/** Answers `atd/plugin/invoke`: `{value}` from the op or function, a refusal otherwise. */
export async function answerInvoke(
  id: RpcId,
  params: unknown,
  scope: SurfaceScope,
): Promise<SurfaceOutbound> {
  const request = paramsOf(PluginSurfaceInvokeParamsSchema, params);
  if (!request) return rpcError(id, ViewErrorCode.invalidParams, 'Expected an invoke target.');
  const { target, input } = request;
  if (target.kind === 'capability' && capabilityTierOf(target.op) === 'gesture') {
    const refusal = admitGesture(scope);
    if (refusal) return refuse(id, refusal);
  }
  if (target.kind === 'capability' && target.op === AGENT_MESSAGE)
    return messageAgent(id, scope, input, { value: null });
  return invoke(id, scope, { target, ...(input === undefined ? {} : { input }) });
}

/** Answers `atd/plugin/message`: the user's message to the task the host picks. */
export async function answerMessage(
  id: RpcId,
  params: unknown,
  scope: SurfaceScope,
): Promise<SurfaceOutbound> {
  const text = paramsOf(PluginSurfaceMessageParamsSchema, params)?.text.trim();
  if (!text) return rpcError(id, ViewErrorCode.invalidParams, i18n.t('tasks:view.refused.empty'));
  const refusal = admitGesture(scope);
  if (refusal) return refuse(id, refusal);
  return messageAgent(id, scope, { text }, {});
}

/** Answers `atd/plugin/open-link`: `{}` once the browser opens an http(s) link. */
export async function answerOpenLink(
  id: RpcId,
  params: unknown,
  scope: SurfaceScope,
): Promise<SurfaceOutbound> {
  const url = paramsOf(PluginSurfaceOpenLinkParamsSchema, params)?.url;
  const href = url === undefined ? null : webLink(url);
  if (!href)
    return rpcError(id, ViewErrorCode.invalidParams, i18n.t('plugins:surface.refused.link'));
  const refusal = admitGesture(scope);
  if (refusal) return refuse(id, refusal);
  try {
    await agentApi().openLink(href);
    return rpcResult(id, {});
  } catch (error) {
    return surfaceRefusal(id, messageOf(error), errorCode(error));
  }
}

/** Forwards `atd/plugin/send` to the runtime's `surface` event; a notification has no answer. */
export function forwardSend(params: unknown, scope: SurfaceScope): void {
  const sent = paramsOf(PluginSurfaceSendParamsSchema, params);
  if (!sent) return;
  void call(scope, { target: { kind: 'send' }, input: sent.data }).catch((error: unknown) => {
    console.warn('A plugin surface could not reach its runtime:', error);
  });
}
