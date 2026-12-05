import {
  localize,
  type InstalledPlugin,
  type NormalizedPlugin,
  type PluginComponent,
  type ReviewScope,
} from '@atd/plugin-kit';

/**
 * The confirm text of a build (C40 §2, §5): the title names the plugin and says when another
 * task built it; the detail lists what the build declares that changes later tasks or runs code
 * (hooks with modes, rules, instructions, capabilities with hosts, MCP servers, executables, the
 * runtime and surfaces), read from the normalized bundle the publish installs. The renderer
 * labels the `pluginBuild` scope itself; this English title is its fallback and the audit's.
 */

/** Characters of one instruction the detail quotes. */
const INSTRUCTION_CHARS = 600;
/** Characters of one rule pattern or MCP argument list the detail quotes. */
const VALUE_CHARS = 200;

export function pluginDisplayName(plugin: NormalizedPlugin): string {
  return (plugin.manifest.displayName ?? plugin.manifest.name).slice(0, 256);
}

function clip(text: string, chars: number): string {
  return text.length > chars ? `${text.slice(0, chars)}…` : text;
}

export function buildTitle(name: string, existing: InstalledPlugin | undefined, taskId: string) {
  if (!existing) return `Build and publish the plugin ${name}`;
  if (existing.source.kind === 'agent' && existing.source.taskId === taskId)
    return `Rebuild ${name}`;
  return `Update ${name} (built in another task)`;
}

/** One line per component of `kind`, or none when the bundle has no such component. */
function section<K extends PluginComponent['kind']>(
  plugin: NormalizedPlugin,
  kind: K,
  label: string,
  describe: (component: Extract<PluginComponent, { kind: K }>) => string,
): string[] {
  const of = (component: PluginComponent): component is Extract<PluginComponent, { kind: K }> =>
    component.kind === kind;
  const lines = plugin.components.filter(of).map((component) => `- ${describe(component)}`);
  return lines.length ? [`${label}:`, ...lines] : [];
}

function capabilities(plugin: NormalizedPlugin): string[] {
  const declared = plugin.atd?.permissions.capabilities ?? [];
  const text = (purpose: string) => localize(plugin.atd?.locales, purpose, 'en');
  const lines = declared.map((capability) => {
    const hosts = capability.hosts ? ` (hosts ${capability.hosts.join(', ')})` : '';
    return `- ${capability.op}${hosts}: ${clip(text(capability.purpose), VALUE_CHARS)}`;
  });
  return lines.length ? ['Capabilities:', ...lines] : [];
}

function runsCode(plugin: NormalizedPlugin, scope: ReviewScope): string[] {
  const runtime = plugin.atd?.runtime;
  const lines = [
    ...(runtime
      ? [`- runtime ${runtime.entry}${runtime.resident ? ', asks to keep running' : ''}`]
      : []),
    ...scope.executables.filter((entry) => !entry.startsWith('runtime:')).map((e) => `- ${e}`),
  ];
  return lines.length ? ['Runs code:', ...lines] : [];
}

/** Kinds the detail does not list one by one, counted. */
function others(plugin: NormalizedPlugin): string[] {
  const listed = new Set(['hook', 'rule', 'instruction', 'mcp', 'surface']);
  const counts = new Map<string, number>();
  for (const { kind } of plugin.components)
    if (!listed.has(kind)) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, count]) => `${count} ${kind}${count === 1 ? '' : 's'}`);
  return parts.length ? [`Also: ${parts.join(', ')}.`] : [];
}

/** The confirm detail of a build of `plugin` from `dir`. */
export function buildDetail(input: {
  plugin: NormalizedPlugin;
  scope: ReviewScope;
  dir: string;
  summary: string;
  reviewLine: string;
}): string {
  const { plugin } = input;
  return [
    `${input.dir}: ${input.summary}`,
    `Plugin: ${plugin.manifest.name}${plugin.manifest.version ? ` ${plugin.manifest.version}` : ''}`,
    input.reviewLine,
    ...section(plugin, 'hook', 'Hooks', (hook) => `${hook.name}: ${hook.event} (${hook.mode})`),
    ...section(plugin, 'rule', 'Rules', (rule) => {
      const match = Object.entries(rule.match).map(([field, pattern]) => `${field} ~ ${pattern}`);
      return `${rule.name}: ${rule.effect} ${rule.tool}${match.length ? ` when ${clip(match.join(', '), VALUE_CHARS)}` : ''}`;
    }),
    ...section(plugin, 'instruction', 'Instructions', (instruction) =>
      `${instruction.name}: ${clip(instruction.text, INSTRUCTION_CHARS)}`.replace(/\s+/g, ' '),
    ),
    ...capabilities(plugin),
    ...section(plugin, 'mcp', 'MCP servers', ({ name, transport }) =>
      transport.type === 'stdio'
        ? `${name}: runs ${clip([transport.command, ...transport.args].join(' '), VALUE_CHARS)}`
        : `${name}: connects to ${transport.url}`,
    ),
    ...runsCode(plugin, input.scope),
    ...section(plugin, 'surface', 'Surfaces', (surface) => `${surface.name} (${surface.type})`),
    ...others(plugin),
  ].join('\n');
}
