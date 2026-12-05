import { createHash } from 'node:crypto';
import type {
  BeforeAgentStartEvent,
  ContextEventResult,
  ContextWithSystemEvent,
  ExtensionAPI,
  ExtensionFactory,
  ToolResultEvent,
  ToolResultEventResult,
} from '@earendil-works/pi-coding-agent';
import type { HookScope } from '@atd/plugin-kit';
import { Compile } from 'typebox/compile';
import {
  errorMessage,
  PLUGIN_HOOK_LIMITS,
  PluginHookResultSchemas,
  type PluginHookResult,
} from '@atd/agent-contracts';
import { beforePrompt } from '../../prompt-context.js';
import { contentText } from '../../transcript.js';
import { applyRewrite, isRewrite, rewriteWindow } from './context-rewrite.js';
import type { HookCall } from './dispatch.js';
import { hooksFor, subscribes, type FrozenHook } from './frozen-set.js';
import { hookRun, modelName, type SessionHooks } from './session.js';

/**
 * The context half of a session's plugin hooks (design §5), registered after the harness:
 * `prompt.compose` and `context.inject` before a prompt, `context.rewrite` on every model request,
 * `tool.after` on each result, and the observe events `turn.end` and `model.select`. Handlers
 * exist only for events a hook of the set subscribes to in this session, and registering never
 * throws. A section never replaces the system prompt: it is one named section among the app's.
 */

/** Custom type of the hidden message that carries a plugin's injected context; session files keep it. */
export const PLUGIN_CONTEXT_TYPE = 'app-plugin-context';
const CONTEXT_TAG = 'plugin_context';

type Model = { provider: string; id: string } | undefined;
type Validated<E extends 'prompt.compose' | 'context.inject' | 'tool.after'> = PluginHookResult<E>;

const PromptCompose = Compile(PluginHookResultSchemas['prompt.compose']);
const ContextInject = Compile(PluginHookResultSchemas['context.inject']);
const ToolAfter = Compile(PluginHookResultSchemas['tool.after']);
const isCompose = (value: unknown): value is Validated<'prompt.compose'> =>
  PromptCompose.Check(value);
const isInject = (value: unknown): value is Validated<'context.inject'> =>
  ContextInject.Check(value) &&
  value.messages.reduce((total, { text }) => total + text.length, 0) <= PLUGIN_HOOK_LIMITS.injected;
const isToolAfter = (value: unknown): value is Validated<'tool.after'> => ToolAfter.Check(value);

/** Text a plugin wrote that cannot open or close the element `tag` that holds it. */
function safeIn(tag: string, text: string): string {
  return text.replace(new RegExp(`<(\\s*/?\\s*)(${tag})`, 'gi'), '&lt;$1$2');
}

/**
 * The system prompt section of a plugin's `prompt.compose`: `plugin_<id>`, with a hash of the id
 * when the tag alphabet cannot spell it as it is, so two plugins never share a section.
 */
export function promptSectionName(pluginId: string): string {
  const readable = pluginId.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  if (readable === pluginId) return `plugin_${readable}`;
  const hash = createHash('sha256').update(pluginId).digest('hex').slice(0, 8);
  return `plugin_${readable.replace(/^_+|_+$/g, '')}_${hash}`;
}

/** The app's attribute text: no quote or angle bracket a name could close the element with. */
function attribute(text: string): string {
  return text.replace(/["<>&\r\n]/g, ' ');
}

/** A `prompt.compose` answer kept for the session, or for one run of a `volatile` hook. */
interface ComposedSection {
  runId: string | null;
  section: string | null;
}

/**
 * `prompt.compose`: each plugin's section, computed once per session (once per run for a
 * `volatile` hook) and set again on every prompt, since Pi rebuilds the sections each time; Pi
 * persists a system prompt patch only when the text changed, so an unchanged section keeps the
 * cached prefix. A hook that fails adds nothing this prompt and is asked again on the next.
 */
async function promptCompose(
  session: SessionHooks,
  sections: Map<string, ComposedSection>,
  event: BeforeAgentStartEvent,
  model: Model,
  signal: AbortSignal | undefined,
): Promise<void> {
  for (const hook of hooksFor(session.hooks, 'prompt.compose', session.scope)) {
    const run = hookRun(session, model);
    const runId = hook.volatile ? run.runId : null;
    let kept = sections.get(hook.name);
    if (kept?.runId !== runId) {
      const answer = await session.dispatcher.policy(hook, { run }, isCompose, {}, signal);
      if (answer.kind !== 'answer') continue;
      kept = { runId, section: answer.value?.section || null };
      sections.set(hook.name, kept);
    }
    const name = promptSectionName(hook.pluginId);
    if (kept.section) event.systemPromptOptions.sections[name] = safeIn(name, kept.section);
  }
}

/**
 * `context.inject`: each plugin's messages for the prompt, in one hidden message per plugin just
 * before it (prompt-context.ts `beforePrompt`), which the session keeps like the run's material.
 */
async function contextInject(
  pi: ExtensionAPI,
  session: SessionHooks,
  event: BeforeAgentStartEvent,
  model: Model,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (event.messageType !== 'user') return;
  const message = event.prompt.slice(0, PLUGIN_HOOK_LIMITS.injected);
  for (const hook of hooksFor(session.hooks, 'context.inject', session.scope)) {
    const payload = { run: hookRun(session, model), message };
    const answer = await session.dispatcher.policy(hook, payload, isInject, {}, signal);
    if (answer.kind !== 'answer' || !answer.value?.messages.length) continue;
    const text = answer.value.messages.map((item) => safeIn(CONTEXT_TAG, item.text)).join('\n\n');
    beforePrompt(pi, {
      customType: PLUGIN_CONTEXT_TYPE,
      content: `<${CONTEXT_TAG} plugin="${attribute(hook.pluginName)}">\n${text}\n</${CONTEXT_TAG}>`,
      display: false,
    });
    session.dispatcher.effect(hook, 'addedContext');
  }
}

/**
 * `context.rewrite` on one model request (trusted runtimes only; the dispatcher skips others).
 * An answer that would leave the request malformed fails the hook and changes nothing. Its effect
 * line is written once per run and plugin.
 */
async function contextRewrite(
  session: SessionHooks,
  shown: Set<string>,
  event: ContextWithSystemEvent,
  model: Model,
  signal: AbortSignal | undefined,
): Promise<ContextEventResult | undefined> {
  let messages = event.messages;
  for (const hook of hooksFor(session.hooks, 'context.rewrite', session.scope)) {
    const { start, payload, truncated } = rewriteWindow(messages);
    const run = hookRun(session, model);
    const answer = await session.dispatcher.policy(
      hook,
      { run, messages: payload, truncated },
      isRewrite,
      {},
      signal,
    );
    if (answer.kind !== 'answer' || answer.value === null) continue;
    const next = applyRewrite(messages, start, answer.value);
    if (next === null) {
      session.dispatcher.fail(hook, {}, 'bad_response');
      continue;
    }
    messages = next;
    const key = `${run.runId}\0${hook.pluginId}`;
    if (shown.has(key)) continue;
    shown.add(key);
    session.dispatcher.effect(hook, 'addedContext');
  }
  return messages === event.messages ? undefined : { messages };
}

/**
 * `tool.after` on one result in dispatch order, each hook seeing what the one before it left. New
 * content replaces the result's whole content, which drops its structured content (it may no
 * longer match); a changed error flag alone keeps both.
 */
async function toolAfter(
  session: SessionHooks,
  event: ToolResultEvent,
  model: Model,
  signal: AbortSignal | undefined,
): Promise<ToolResultEventResult | undefined> {
  const scope: HookScope = event.parentToolCallId === undefined ? session.scope : 'codemode';
  const call: HookCall = {
    toolCallId: event.toolCallId,
    parentToolCallId: event.parentToolCallId,
    tool: event.toolName,
  };
  let content = event.content;
  let isError = event.isError;
  for (const hook of hooksFor(session.hooks, 'tool.after', scope)) {
    const text = contentText(content);
    const payload = {
      run: hookRun(session, model),
      tool: event.toolName,
      toolCallId: event.toolCallId,
      input: { ...event.input },
      content: text.slice(0, PLUGIN_HOOK_LIMITS.content),
      truncated: text.length > PLUGIN_HOOK_LIMITS.content,
      isError,
    };
    const answer = await session.dispatcher.policy(hook, payload, isToolAfter, call, signal);
    if (answer.kind !== 'answer' || answer.value === null) continue;
    const { value } = answer;
    const replaced = value.content !== undefined && value.content !== text;
    const flagged = value.isError !== undefined && value.isError !== isError;
    if (replaced) content = [{ type: 'text', text: value.content ?? '' }];
    if (flagged) isError = value.isError ?? isError;
    if (replaced || flagged) session.dispatcher.effect(hook, 'changedResult', call, value.note);
  }
  const replaced = content !== event.content;
  if (!replaced && isError === event.isError) return undefined;
  return { ...(replaced ? { content } : {}), ...(isError === event.isError ? {} : { isError }) };
}

/** Token counts of a settled assistant message, as `turn.end` reports them. */
function turnUsage(message: { role: string; usage?: unknown }) {
  const usage = message.role === 'assistant' ? message.usage : undefined;
  if (typeof usage !== 'object' || usage === null) return null;
  const count = (key: string) => {
    const value: unknown = Reflect.get(usage, key);
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  };
  return {
    input: count('input'),
    output: count('output'),
    cacheRead: count('cacheRead'),
    cacheWrite: count('cacheWrite'),
  };
}

/** Registers the context hooks a session's set subscribes to; never throws. */
export function registerContextHooks(pi: ExtensionAPI, session: SessionHooks): void {
  const has = (event: FrozenHook['event']) => subscribes(session.hooks, event, session.scope);
  const { dispatcher } = session;
  try {
    if (has('prompt.compose') || has('context.inject')) {
      const sections = new Map<string, ComposedSection>();
      pi.on('before_agent_start', async (event, ctx) => {
        await promptCompose(session, sections, event, ctx.model, ctx.signal);
        await contextInject(pi, session, event, ctx.model, ctx.signal);
      });
    }
    if (has('context.rewrite')) {
      const shown = new Set<string>();
      pi.on('context_with_system', (event, ctx) =>
        contextRewrite(session, shown, event, ctx.model, ctx.signal),
      );
    }
    if (has('tool.after'))
      pi.on('tool_result', (event, ctx) => toolAfter(session, event, ctx.model, ctx.signal));
    // Observe hooks never answer: the boundary keeps its entries and `continue` as they are.
    if (has('turn.end'))
      pi.on('turn_end', (event, ctx) => {
        const run = hookRun(session, ctx.model);
        const payload = {
          run,
          usage: turnUsage(event.message),
          toolCalls: event.toolResults.length,
        };
        dispatcher.observe(hooksFor(session.hooks, 'turn.end', session.scope), payload);
      });
    if (has('model.select'))
      pi.on('model_select', (event) => {
        const run = hookRun(session, event.model);
        const previous = event.previousModel ? modelName(event.previousModel) : null;
        const payload = { run, model: run.model, previous };
        dispatcher.observe(hooksFor(session.hooks, 'model.select', session.scope), payload);
      });
  } catch (error) {
    session.log.warn('Plugin context hooks were not registered; the session runs without them.', {
      taskId: session.taskId,
      error: errorMessage(error),
    });
  }
}

/** The parent session's context hooks, registered after the harness. */
export function pluginContextExtension(session: SessionHooks): ExtensionFactory {
  return (pi) => registerContextHooks(pi, session);
}
