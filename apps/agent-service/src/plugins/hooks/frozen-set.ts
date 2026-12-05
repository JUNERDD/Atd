import type { HookScope } from '@atd/plugin-kit';
import {
  isPluginHookEvent,
  PLUGIN_HOOK_EVENT_SPECS,
  type PluginHookEvent,
} from '@atd/agent-contracts';
import type { KindComponent } from '../kind-components.js';
import type { FrozenPluginTool } from '../tools/frozen.js';

/**
 * The plugin hooks and tools a run froze (design §5, D8): which plugins run code for the run's
 * agent, at which revision, and on which events. Sessions copy it when they are built and the
 * run binding keys on it (run-binding.ts), so a session only ever serves runs with the same set.
 */

/** One hook subscription a run froze, as its dispatcher runs it. */
export interface FrozenHook {
  pluginId: string;
  /** The plugin revision the run froze; its runtime runs that revision. */
  revision: string;
  /** The plugin's display name, for effects, audits and notices. */
  pluginName: string;
  /** The hook item's qualified name, `<plugin>:<event-with-dashes>-<mode>`. */
  name: string;
  event: PluginHookEvent;
  /** Higher runs first; ties run in plugin id order. */
  priority: number;
  /** Where it applies: its declaration's scopes, else its event's default (D17). */
  scopes: readonly HookScope[];
  /** `prompt.compose`: recompute every run instead of once per session. */
  volatile: boolean;
}

/** What a run's agent runs of plugins: hooks in dispatch order and tools in catalog order. */
export interface PluginAgentSet {
  hooks: readonly FrozenHook[];
  tools: readonly FrozenPluginTool[];
  /** The app language the run froze its plugin text in, which hook payloads name. */
  language: string;
}

/** No plugin hooks or tools: a lite run, a run without plugins, or plugins unavailable. */
export const NO_PLUGIN_AGENT_SET: PluginAgentSet = { hooks: [], tools: [], language: 'en' };

/** Where a session's hooks run: a parent task's session or a subagent child's. */
export type SessionScope = 'parent' | 'subagent';

/** Events whose subscriptions also run on a codemode script's calls (`codemode` scope). */
const CALL_EVENTS: ReadonlySet<PluginHookEvent> = new Set(['tool.before', 'tool.after']);

function byDispatchOrder(a: FrozenHook, b: FrozenHook): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.pluginId !== b.pluginId) return a.pluginId < b.pluginId ? -1 : 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * Freezes a run's hook items (plugins/run-content.ts) in dispatch order. A subscription to an
 * event this build does not dispatch, or in another mode than its event's, never runs; its
 * qualified name is returned in `ignored`.
 */
export function freezeHooks(found: readonly KindComponent<'hook'>[]): {
  hooks: FrozenHook[];
  ignored: string[];
} {
  const hooks: FrozenHook[] = [];
  const ignored: string[] = [];
  for (const { plugin, component, item } of found) {
    const { event } = component;
    if (!isPluginHookEvent(event) || PLUGIN_HOOK_EVENT_SPECS[event].mode !== component.mode) {
      ignored.push(item.name);
      continue;
    }
    hooks.push({
      pluginId: plugin.id,
      revision: plugin.revision,
      pluginName: plugin.plugin.manifest.displayName ?? plugin.id,
      name: item.name,
      event,
      priority: component.priority,
      scopes: component.scopes ?? PLUGIN_HOOK_EVENT_SPECS[event].defaultScopes,
      volatile: component.volatile,
    });
  }
  return { hooks: hooks.sort(byDispatchOrder), ignored };
}

/**
 * The hooks of `event` that apply where `scope` names, in dispatch order. A tool event's call
 * scope is `codemode` for a script's calls, else the session's own.
 */
export function hooksFor(
  hooks: readonly FrozenHook[],
  event: PluginHookEvent,
  scope: HookScope,
): FrozenHook[] {
  return hooks.filter((hook) => hook.event === event && hook.scopes.includes(scope));
}

/** Whether any hook of `event` can run in a session of `scope`, so it registers a handler. */
export function subscribes(
  hooks: readonly FrozenHook[],
  event: PluginHookEvent,
  scope: SessionScope,
): boolean {
  return hooks.some(
    (hook) =>
      hook.event === event &&
      (hook.scopes.includes(scope) || (CALL_EVENTS.has(event) && hook.scopes.includes('codemode'))),
  );
}

/**
 * The run binding's `plugins` part (run-binding.ts): every hooked plugin's id and revision with
 * its subscriptions, and the plugin tools by model-visible name. Any change rebuilds the session,
 * whose handlers were registered for exactly this set.
 */
export function pluginBindingKey(set: PluginAgentSet): unknown {
  return {
    hooks: set.hooks.map((hook) => [
      hook.pluginId,
      hook.revision,
      hook.event,
      hook.priority,
      hook.scopes,
      hook.volatile,
    ]),
    // The title is in the run's language, which the revision does not cover.
    tools: set.tools.map((tool) => [
      tool.proxyName,
      tool.pluginId,
      tool.revision,
      tool.title ?? null,
    ]),
  };
}
