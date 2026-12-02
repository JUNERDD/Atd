import { createHash } from 'node:crypto';
import { localize } from '@atd/plugin-kit';
import { cleanProxyPart, fitProxyName } from '../../mcp/proxy-names.js';
import type { KindComponent } from '../kind-components.js';
import type { FrozenRule } from '../rules.js';

/**
 * Plugin tools (design §5): tools a plugin declares in its manifest (never at runtime), which the
 * run freezes by content and the session registers as proxies its runtime answers
 * (plugins/tools/proxy.ts). The model sees each as `plugin__<plugin>__<tool>`, named by the MCP
 * proxies' rules (mcp/proxy-names.ts): the tool alphabet, 64 characters at most.
 */

/** One plugin tool a run froze. */
export interface FrozenPluginTool {
  pluginId: string;
  /** The plugin revision the run froze; its runtime answers the calls. */
  revision: string;
  /** The plugin's display name, for the confirm and the tool's label. */
  pluginName: string;
  /** The tool's qualified name, `<plugin>:<tool>`, which plugin rules may name it by. */
  name: string;
  /** The tool's name within its plugin, which its runtime registered. */
  localName: string;
  /** The model-visible name the session registers. */
  proxyName: string;
  /** Its title in the run's language, for the transcript; absent without one. */
  title?: string;
  /** Model-visible, never localized. */
  description: string;
  /** JSON Schema of the input, as plugin-kit validated it. */
  parameters: Readonly<Record<string, unknown>>;
  /** A `toolRenderer` surface of the plugin that draws the call. */
  renderer?: string;
}

/** Hex characters of the plugin id hash in a prefix that carries one. */
const ID_HASH_LENGTH = 10;
/** A plugin part that cleaning left alone: no `_` runs, none at either end. */
const PLAIN_PART = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*$/;
/** What a prefix may take of a 64-character name, as for MCP prefixes. */
const MAX_PREFIX_LENGTH = 55;

/**
 * The prefix every tool of one plugin shares: `plugin__<plugin>__`. An id the tool alphabet cannot
 * spell as it is (`kit.io`, `my-kit`), or one too long, keeps a readable part and a hash of the
 * whole id, so `kit.io` and `kit_io` never share a prefix.
 */
function pluginToolPrefix(pluginId: string): string {
  const plain = `plugin__${pluginId}__`;
  if (PLAIN_PART.test(pluginId) && plain.length <= MAX_PREFIX_LENGTH) return plain;
  const hash = createHash('sha256').update(pluginId).digest('hex').slice(0, ID_HASH_LENGTH);
  const room = MAX_PREFIX_LENGTH - `plugin___${hash}__`.length;
  const part = cleanProxyPart(pluginId)
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, room)
    .replace(/_+$/, '');
  return part ? `plugin__${part}_${hash}__` : `plugin__${hash}__`;
}

/**
 * The model-visible name of a plugin's tool. `taken` holds the names earlier tools of the run
 * already have; a clash (two tool names that clean alike) gets `_2`, `_3`, … like MCP proxies.
 */
export function pluginToolName(
  pluginId: string,
  tool: string,
  taken: ReadonlySet<string> = new Set(),
): string {
  const name = `${pluginToolPrefix(pluginId)}${cleanProxyPart(tool)}`;
  const seed = `${pluginId}\0${tool}`;
  let candidate = fitProxyName(name, seed);
  for (let attempt = 2; taken.has(candidate); attempt += 1)
    candidate = fitProxyName(`${name}_${attempt}`, `${seed}\0${attempt}`);
  return candidate;
}

/** Freezes a run's tool items (plugins/run-content.ts) in catalog order, each with its name. */
export function freezePluginTools(
  found: readonly KindComponent<'tool'>[],
  language: string,
): FrozenPluginTool[] {
  const taken = new Set<string>();
  return found.map(({ plugin, component, item }) => {
    const proxyName = pluginToolName(plugin.id, component.name, taken);
    taken.add(proxyName);
    const locales = plugin.plugin.atd?.locales;
    return {
      pluginId: plugin.id,
      revision: plugin.revision,
      pluginName: plugin.plugin.manifest.displayName ?? plugin.id,
      name: item.name,
      localName: component.name,
      proxyName,
      ...(component.title === undefined
        ? {}
        : { title: localize(locales, component.title, language) }),
      description: component.description,
      parameters: component.parameters,
      ...(component.renderer === undefined ? {} : { renderer: component.renderer }),
    };
  });
}

/**
 * Plugin rules name a plugin tool by its qualified name (`<plugin>:<tool>`) and match the
 * model-visible name a call carries, so a rule naming one of the run's plugin tools is pointed at
 * its proxy name. Other rules are returned as they are.
 */
export function withProxyNames(
  rules: readonly FrozenRule[],
  tools: readonly FrozenPluginTool[],
): FrozenRule[] {
  const byName = new Map(tools.map((tool) => [tool.name, tool.proxyName]));
  return rules.map((rule) => {
    const proxyName = byName.get(rule.tool);
    return proxyName === undefined ? rule : { ...rule, tool: proxyName };
  });
}
