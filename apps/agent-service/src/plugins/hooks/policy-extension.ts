import { validateToolArguments } from '@earendil-works/pi-ai';
import type {
  ExtensionAPI,
  ExtensionFactory,
  InputEvent,
  InputEventResult,
  ToolCallEvent,
  ToolCallEventResult,
} from '@earendil-works/pi-coding-agent';
import type { HookScope } from '@atd/plugin-kit';
import { Compile } from 'typebox/compile';
import {
  errorMessage,
  PLUGIN_HOOK_LIMITS,
  PluginHookResultSchemas,
  type PluginHookResult,
} from '@atd/agent-contracts';
import { forceAsk, hasForcedAsk } from '../../harness/forced-ask.js';
import { isJsonObject } from '../../mcp/policy.js';
import { reachesConfirm } from '../../harness/forced-ask-tools.js';
import { NO_WORKAROUND } from '../rules-policy.js';
import type { HookCall } from './dispatch.js';
import { hooksFor, subscribes, type FrozenHook } from './frozen-set.js';
import { hookRun, type SessionHooks } from './session.js';

/**
 * The policy half of a session's plugin hooks (design §5): `tool.before` on every call pi
 * announces (codemode's nested calls included) and `input.transform` on the user's input. The
 * parent registers it right after the plugin rules, before any other extension, so a hook decides
 * a call before the subagent guard or a delegation starts; a child registers it in its
 * `session_start` (subagents/child-bridge.ts). Handlers exist only for events a hook of the set
 * subscribes to in this session, and registering never throws.
 */

const ToolBefore = Compile(PluginHookResultSchemas['tool.before']);
const InputTransform = Compile(PluginHookResultSchemas['input.transform']);

type ToolBeforeResult = PluginHookResult<'tool.before'>;
type InputTransformResult = PluginHookResult<'input.transform'>;

const isToolBefore = (value: unknown): value is ToolBeforeResult => ToolBefore.Check(value);
const isInputTransform = (value: unknown): value is InputTransformResult =>
  InputTransform.Check(value);

function blockReason(hook: FrozenHook, reason: string | undefined): string {
  const why = reason ? `: ${reason}` : '.';
  return `Plugin "${hook.pluginName}" does not allow this call${why} ${NO_WORKAROUND}`;
}

/** The failure default of `tool.before` (D8): a hook that could not decide denies the call. */
function failedReason(hook: FrozenHook, code: string): string {
  const what = code === 'timeout' ? 'did not answer in time' : 'could not check it';
  return `Plugin "${hook.pluginName}" checks this tool's calls and ${what}, so Atd blocked the call. ${NO_WORKAROUND}`;
}

/** Why an `ask` on a tool that cannot ask the user blocks the call (C19). */
function askBlockReason(hook: FrozenHook, tool: string, reason: string | undefined): string {
  const why = reason ? `: ${reason}` : '.';
  return `Plugin "${hook.pluginName}" requires confirmation for ${tool}, which Atd cannot ask for here${why} ${NO_WORKAROUND}`;
}

/** The rewritten input when the tool's own schema accepts it (coerced as pi would), else null. */
function checkedInput(
  pi: Pick<ExtensionAPI, 'getAllTools'>,
  tool: string,
  input: Record<string, unknown>,
): Record<string, unknown> | null {
  const info = pi.getAllTools().find((candidate) => candidate.name === tool);
  if (!info || !isJsonObject(input)) return null;
  try {
    const value: unknown = validateToolArguments(
      { name: tool, description: '', parameters: info.parameters },
      { type: 'toolCall', id: '', name: tool, arguments: input },
    );
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { ...value }
      : null;
  } catch {
    return null;
  }
}

/** Pi reads a call's input from the event object itself, so a rewrite replaces it in place. */
function replaceInput(target: object, next: Record<string, unknown>): void {
  for (const key of Object.keys(target)) Reflect.deleteProperty(target, key);
  Object.assign(target, next);
}

/**
 * Runs `tool.before` on one call in dispatch order, stopping at the first block. A hook's new
 * input replaces the call's once the tool's schema accepts it; one it rejects fails the hook. An
 * `ask` marks the call for one confirm (the first plugin's mark names the card), or blocks a call
 * that never reaches a confirm (C19); an unattended run's gate declines the marked call.
 */
async function toolBefore(
  pi: Pick<ExtensionAPI, 'getAllTools'>,
  session: SessionHooks,
  event: ToolCallEvent,
  model: { provider: string; id: string } | undefined,
  signal: AbortSignal | undefined,
): Promise<ToolCallEventResult | undefined> {
  const scope: HookScope = event.parentToolCallId === undefined ? session.scope : 'codemode';
  const hooks = hooksFor(session.hooks, 'tool.before', scope);
  const call: HookCall = {
    toolCallId: event.toolCallId,
    parentToolCallId: event.parentToolCallId,
    tool: event.toolName,
  };
  const { dispatcher } = session;
  for (const hook of hooks) {
    const payload = {
      run: hookRun(session, model),
      tool: event.toolName,
      toolCallId: event.toolCallId,
      input: { ...event.input },
      scope,
      ...(event.parentToolCallId === undefined ? {} : { parentToolCallId: event.parentToolCallId }),
    };
    const answer = await dispatcher.policy(hook, payload, isToolBefore, call, signal);
    if (answer.kind === 'skipped') continue;
    if (answer.kind === 'failed') {
      dispatcher.effect(hook, 'blocked', call);
      return { block: true, reason: failedReason(hook, answer.code) };
    }
    const value = answer.value;
    if (value === null) continue;
    if (value.decision === 'block') {
      dispatcher.effect(hook, 'blocked', call, value.reason);
      return { block: true, reason: blockReason(hook, value.reason) };
    }
    if (value.input !== undefined) {
      const input = checkedInput(pi, event.toolName, value.input);
      if (input === null) {
        dispatcher.effect(hook, 'blocked', call);
        return { block: true, reason: failedReason(hook, 'bad_response') };
      }
      replaceInput(event.input, input);
      dispatcher.effect(hook, 'changedInput', call, value.reason);
    }
    if (value.decision !== 'ask') continue;
    if (!reachesConfirm(session.confirming, event.toolName)) {
      dispatcher.effect(hook, 'blocked', call, value.reason, 'block');
      return { block: true, reason: askBlockReason(hook, event.toolName, value.reason) };
    }
    const key = {
      taskId: session.taskId,
      executionId: session.executionId(),
      toolCallId: event.toolCallId,
    };
    if (!hasForcedAsk(key))
      forceAsk(key, {
        pluginId: hook.pluginId,
        pluginName: hook.pluginName.slice(0, 256),
        ...(value.reason ? { reason: value.reason } : {}),
      });
    dispatcher.effect(hook, 'asked', call, value.reason);
  }
  return undefined;
}

/**
 * Runs `input.transform` on the user's input in dispatch order: each hook sees the text the one
 * before it left. A `handled` answer ends the input there, with the hook's reply on its effect
 * line. Text over the payload cap, and input other extensions send, reach no hook.
 */
async function inputTransform(
  session: SessionHooks,
  event: InputEvent,
  model: { provider: string; id: string } | undefined,
  signal: AbortSignal | undefined,
): Promise<InputEventResult | undefined> {
  if (event.source === 'extension' || event.text.length > PLUGIN_HOOK_LIMITS.input)
    return undefined;
  const { dispatcher } = session;
  const images = (event.images ?? []).map(({ mimeType }) => ({ mimeType }));
  let text = event.text;
  for (const hook of hooksFor(session.hooks, 'input.transform', session.scope)) {
    const payload = { run: hookRun(session, model), text, images };
    const answer = await dispatcher.policy(hook, payload, isInputTransform, {}, signal);
    if (answer.kind !== 'answer' || answer.value === null) continue;
    const value = answer.value;
    if ('handled' in value) {
      dispatcher.effect(hook, 'changedMessage', {}, value.reply);
      return { action: 'handled' };
    }
    if (value.text === text) continue;
    text = value.text;
    dispatcher.effect(hook, 'changedMessage');
  }
  if (text === event.text) return undefined;
  return { action: 'transform', text, ...(event.images ? { images: event.images } : {}) };
}

/** Registers the policy hooks a session's set subscribes to; never throws. */
export function registerPolicyHooks(
  pi: Pick<ExtensionAPI, 'on' | 'getAllTools'>,
  session: SessionHooks,
): void {
  try {
    if (subscribes(session.hooks, 'tool.before', session.scope))
      pi.on('tool_call', (event, ctx) => toolBefore(pi, session, event, ctx.model, ctx.signal));
    if (subscribes(session.hooks, 'input.transform', session.scope))
      pi.on('input', (event, ctx) => inputTransform(session, event, ctx.model, ctx.signal));
  } catch (error) {
    session.log.warn('Plugin policy hooks were not registered; the session runs without them.', {
      taskId: session.taskId,
      error: errorMessage(error),
    });
  }
}

/** The parent session's policy hooks, registered right after the plugin rules. */
export function pluginPolicyExtension(session: SessionHooks): ExtensionFactory {
  return (pi) => registerPolicyHooks(pi, session);
}
