import type { PluginRunSnapshot } from '@atd/plugin-kit';
import { freezeHooks, NO_PLUGIN_AGENT_SET, type PluginAgentSet } from './hooks/frozen-set.js';
import type { PluginView } from './host.js';
import { renderPluginInstructions, type RenderedInstructions } from './instructions-section.js';
import { componentsOfKind, type KindComponent } from './kind-components.js';
import { freezeRules, type FrozenRule } from './rules.js';
import { freezePluginTools, withProxyNames } from './tools/frozen.js';

/**
 * What a run uses of the kinds frozen by content (D14): the snapshot names each effective item
 * with its plugin revision and content hash, and the run reads exactly that content. Only items
 * the snapshot froze count, so an item turned off or updated after the freeze changes nothing.
 */

/** The kinds a run snapshot freezes by content. */
type ContentKind = keyof PluginRunSnapshot['content'];

/** One content kind of a run: the frozen components, and the frozen items the view lacks. */
export interface FrozenContent<K extends ContentKind> {
  /** In snapshot order (catalog order: plugin, then component). */
  found: KindComponent<K>[];
  /**
   * Qualified names whose frozen content the view no longer has: the snapshot was taken by an
   * earlier freeze of the run, and the plugin changed since. Their content cannot be recovered.
   */
  missing: string[];
}

/** The components of `kind` the run froze, matched by name, revision and content hash. */
export function frozenContent<K extends ContentKind>(
  view: PluginView,
  snapshot: PluginRunSnapshot,
  kind: K,
): FrozenContent<K> {
  const current = new Map(componentsOfKind(view, kind).map((entry) => [entry.item.name, entry]));
  const found: KindComponent<K>[] = [];
  const missing: string[] = [];
  for (const frozen of snapshot.content[kind]) {
    const entry = current.get(frozen.name);
    if (entry?.plugin.revision === frozen.revision && entry.item.contentHash === frozen.hash)
      found.push(entry);
    else missing.push(frozen.name);
  }
  return { found, missing };
}

/** The plugin content a run applies, frozen once at accept (run-freeze.ts). */
export interface RunPluginContent {
  instructions: RenderedInstructions;
  rules: FrozenRule[];
  /** The hooks and tools the run's agent runs (plugins/hooks/, plugins/tools/). */
  agent: PluginAgentSet;
  /** Frozen items whose content was no longer available. */
  missing: string[];
  /** Hooks on events or in modes this build never dispatches (plugins/hooks/frozen-set.ts). */
  ignoredHooks: string[];
}

/** A run without plugin content: plugins were unavailable to it (run-freeze.ts). */
export const NO_PLUGIN_CONTENT: RunPluginContent = {
  instructions: { text: '', truncated: [] },
  rules: [],
  agent: NO_PLUGIN_AGENT_SET,
  missing: [],
  ignoredHooks: [],
};

/**
 * Freezes a run's instructions, rules, hooks and tools from the view its snapshot was read with.
 * Rules that name one of the run's plugin tools by its qualified name match its proxy name.
 */
export function freezePluginContent(
  view: PluginView,
  snapshot: PluginRunSnapshot,
  language: string,
): RunPluginContent {
  const instructions = frozenContent(view, snapshot, 'instruction');
  const rules = frozenContent(view, snapshot, 'rule');
  const hooks = frozenContent(view, snapshot, 'hook');
  const tools = frozenContent(view, snapshot, 'tool');
  const frozenHooks = freezeHooks(hooks.found);
  const frozenTools = freezePluginTools(tools.found, language);
  return {
    instructions: renderPluginInstructions(instructions.found),
    rules: withProxyNames(freezeRules(rules.found, language), frozenTools),
    agent: { hooks: frozenHooks.hooks, tools: frozenTools, language },
    missing: [...instructions.missing, ...rules.missing, ...hooks.missing, ...tools.missing],
    ignoredHooks: frozenHooks.ignored,
  };
}
