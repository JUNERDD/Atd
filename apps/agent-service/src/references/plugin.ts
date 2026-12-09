import { LOAD_SKILL_TOOL, type McpServerConfig } from '@atd/agent-contracts';
import type { PluginRunSnapshot } from '@atd/plugin-kit';
import type { RunCatalogAgents } from '../atd-agents/run-agents.js';
import { mcpProxyPrefix } from '../mcp/index.js';
import type { McpToolSelection } from '../mcp/staging.js';
import type { PluginView } from '../plugins/host.js';
import type { FrozenPluginTool } from '../plugins/tools/frozen.js';
import type { RunSkillCatalog } from '../skills/skill-catalog.js';
import { clip, oneLine } from './conversation.js';

/** Characters of a plugin description repeated in its reference hint. */
const DESCRIPTION_CHARS = 400;

/** What a run's plugin freeze keeps so `@plugin` references resolve against the same snapshot. */
export interface PluginReferenceSource {
  view: PluginView;
  snapshot: PluginRunSnapshot;
}

export interface PluginReferenceContext {
  plugins: PluginReferenceSource | null;
  pluginTools: readonly FrozenPluginTool[];
  skillCatalog: RunSkillCatalog;
  mcp: { servers: McpServerConfig[]; selected: McpToolSelection[] | null } | null;
  agents: RunCatalogAgents;
}

export type PluginReferenceResult =
  | { text: string; audit: Record<string, unknown> }
  | { label: string; reason: string };

/**
 * Resolves an `@plugin` reference against the run's frozen plugin snapshot, MCP servers, runtime
 * plugin tools, skill catalog, and registered subagents. Returns an unavailable note when the
 * plugin is missing, disabled, unconfigured, or has no active capabilities in this run.
 */
export function resolvePluginReference(
  pluginId: string,
  context: PluginReferenceContext,
): PluginReferenceResult {
  const defaultLabel = `Plugin "${pluginId}"`;
  if (!context.plugins)
    return { label: defaultLabel, reason: 'plugins are unavailable in this run' };
  const { view, snapshot } = context.plugins;
  const plugin = view.catalog.plugins.find(
    (entry) => entry.origin === 'installed' && entry.id === pluginId,
  );
  if (!plugin) return { label: defaultLabel, reason: 'it is not installed' };
  const displayName = oneLine(plugin.displayName || plugin.name || pluginId);
  const label = displayName === pluginId ? defaultLabel : `Plugin "${displayName}" (${pluginId})`;
  if (!plugin.enabled) return { label, reason: 'it is disabled' };
  if (plugin.needsConfig)
    return { label, reason: 'it needs configuration in Settings › Extensions' };
  if (!snapshot.plugins.some((entry) => entry.id === pluginId))
    return { label, reason: 'it is not active in this run' };

  const items = view.catalog.items.filter((item) => item.pluginId === pluginId);
  const mcpNames = new Set(
    items
      .filter((item) => item.kind === 'mcp' && snapshot.items.mcp.includes(item.name))
      .map((item) => item.name),
  );
  const activeServers = (context.mcp?.servers ?? []).filter((server) => {
    if (!mcpNames.has(server.serverId) || server.disabled) return false;
    const selected = context.mcp?.selected;
    return !selected || selected.some((tool) => tool.connectionId === server.connectionId);
  });
  const mcpPrefixes = activeServers.map((server) => `${mcpProxyPrefix(server.serverId)}*`);
  const needsSearch = activeServers.some((server) => server.exposure !== 'direct');

  const runtimeTools = context.pluginTools
    .filter((tool) => tool.pluginId === pluginId)
    .map((tool) => tool.proxyName);

  const skillNames = new Set(
    items
      .filter((item) => item.kind === 'skill' && snapshot.items.skill.includes(item.name))
      .map((item) => item.name),
  );
  const skills = context.skillCatalog.invocable
    .filter((skill) => skillNames.has(skill.name))
    .map((skill) => skill.name);

  const agentNames = new Set(
    items
      .filter((item) => item.kind === 'agent' && snapshot.items.agent.includes(item.name))
      .map((item) => item.name),
  );
  const agents = context.agents.registered
    .filter((entry) => agentNames.has(entry.name))
    .map((entry) => entry.agent.name);

  const hasGuardrails = items.some(
    (item) =>
      (item.kind === 'instruction' || item.kind === 'rule' || item.kind === 'hook') &&
      snapshot.items[item.kind].includes(item.name),
  );

  if (
    !mcpPrefixes.length &&
    !runtimeTools.length &&
    !skills.length &&
    !agents.length &&
    !hasGuardrails
  ) {
    return { label, reason: 'none of its tools or skills are active for this message' };
  }

  const description = plugin.description
    ? clip(oneLine(plugin.description), DESCRIPTION_CHARS)
    : '';
  const lines = [description ? `${label}: ${description}` : `${label}.`];
  if (mcpPrefixes.length) {
    const search = needsSearch
      ? ' Load any that are not among your tools yet with tool_search.'
      : '';
    lines.push(
      `Prefer its MCP tools (${mcpPrefixes.join(', ')}) where they fit this request.${search}`,
    );
  }
  if (runtimeTools.length) {
    lines.push(`Prefer its plugin tools (${runtimeTools.join(', ')}) where they fit this request.`);
  }
  if (skills.length) {
    const noun = skills.length === 1 ? 'skill' : 'skills';
    const verb = skills.length === 1 ? 'it fits' : 'they fit';
    lines.push(
      `Load its relevant ${noun} with ${LOAD_SKILL_TOOL} when ${verb} this request: ${skills.join(', ')}.`,
    );
  }
  if (agents.length) {
    const noun = agents.length === 1 ? 'subagent' : 'subagents';
    lines.push(
      `Prefer its ${noun} (${agents.join(', ')}) via the subagent tool when delegation suits this request.`,
    );
  }
  if (
    !mcpPrefixes.length &&
    !runtimeTools.length &&
    !skills.length &&
    !agents.length &&
    hasGuardrails
  ) {
    lines.push('Its instructions and guardrails are active in this conversation.');
  }
  if (mcpPrefixes.length || runtimeTools.length) lines.push('Every other tool stays available.');

  return {
    text: lines.join('\n'),
    audit: {
      reference: 'plugin',
      target: pluginId,
      decision: 'included',
      mcpPrefixes,
      runtimeTools,
      skills,
      agents,
    },
  };
}
