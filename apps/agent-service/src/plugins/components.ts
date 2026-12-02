import type { McpServerConfig, ServiceCommandFull } from '@atd/agent-contracts';
import type {
  ComponentKind,
  InstalledPlugin,
  PluginComponent,
  PluginDiagnostic,
  PluginRunSnapshot,
  ResolvedItem,
  SubstitutionContext,
} from '@atd/plugin-kit';
import type { SkillRevisionRecord } from '../skills/versions.js';
import { PluginHost, type PluginView } from './host.js';
import { mapCommand } from './map-commands.js';
import { componentIcon } from './contributions/icons.js';
import {
  isHotkeyTrigger,
  isRuntimeCommand,
  isViewCommand,
  mapDispatchCommand,
  type HotkeyTrigger,
} from './map-dispatch-commands.js';
import { mapAgent, mapMcp, mapSkill, type PluginAgent } from './map.js';

/**
 * The component kinds that map to service models. The kinds only the Atd extension contributes
 * have none yet: they are listed and switched as items (plugins/detail.ts, toggle.ts) and stay
 * inert until the shard that implements each one maps it here.
 */
export type MappedKind = Extract<ComponentKind, 'skill' | 'agent' | 'mcp' | 'command'>;
/** What maps: the mapped kinds, plus hotkey triggers, which are listed as commands (C28). */
type MappedComponent = Extract<PluginComponent, { kind: MappedKind }> | HotkeyTrigger;

/**
 * Whether a caller asking for `kinds` gets `component` mapped. Every kind has its own branch: the
 * inert kinds map to nothing; a command maps with a prompt, a runtime or a view handler (C32),
 * and a hotkey trigger maps as a command that runs its function (C28), while surface handlers
 * wait for the surfaces (plan T6) so no row would fail; a kind this service does not know is
 * refused, never mapped as another kind.
 */
function wanted(
  component: PluginComponent,
  kinds: ReadonlySet<MappedKind>,
): component is MappedComponent {
  switch (component.kind) {
    case 'skill':
    case 'agent':
    case 'mcp':
      return kinds.has(component.kind);
    case 'command':
      return kinds.has('command') && component.handler.kind !== 'surface';
    case 'trigger':
      return kinds.has('command') && isHotkeyTrigger(component);
    case 'instruction':
    case 'rule':
    case 'theme':
    case 'tool':
    case 'hook':
    case 'view':
    case 'surface':
    case 'automation':
    case 'preset':
    case 'statusItem':
      return false;
    default:
      return unknownComponent(component);
  }
}

/**
 * The plugin model and the routes' kinds are validated on read, so these only guard a kind added
 * without a branch: a component, or a bare item kind.
 */
export function unknownComponent(component: never): never {
  throw new TypeError(`Unknown plugin component kind "${String(Reflect.get(component, 'kind'))}".`);
}

export function unknownKind(kind: never): never {
  throw new TypeError(`Unknown plugin item kind "${String(kind)}".`);
}

/** One mapped component with the resolved item that says whether it is effective. */
export interface Mapped<T> {
  item: ResolvedItem;
  value: T;
}

/** Installed plugins' components as service models, plus what mapping reported per plugin. */
export interface PluginComponents {
  skills: Mapped<SkillRevisionRecord>[];
  agents: Mapped<PluginAgent>[];
  mcp: Mapped<McpServerConfig>[];
  commands: Mapped<ServiceCommandFull>[];
  /** Mapping and substitution diagnostics by plugin id, beside the plugin's own. */
  diagnostics: Map<string, PluginDiagnostic[]>;
}

function report(components: PluginComponents, pluginId: string, found: PluginDiagnostic[]): void {
  if (!found.length) return;
  components.diagnostics.set(pluginId, [...(components.diagnostics.get(pluginId) ?? []), ...found]);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Maps the components of every installed plugin in `view`, restricted to `kinds`. Items are
 * mapped whether or not they are effective, so lists can show them switched off; callers that
 * build a run filter on `item.enabled` or a run snapshot. A component that fails to map is left
 * out with a diagnostic on its plugin, never failing the others.
 */
export async function mapPluginComponents(
  host: PluginHost,
  view: PluginView,
  kinds: ReadonlySet<MappedKind>,
): Promise<PluginComponents> {
  const components: PluginComponents = {
    skills: [],
    agents: [],
    mcp: [],
    commands: [],
    diagnostics: new Map(),
  };
  const items = new Map(
    view.catalog.items.map((item) => [`${item.pluginId}\0${item.kind}\0${item.localName}`, item]),
  );
  for (const plugin of view.installed) {
    const mapped: MappedComponent[] = [];
    for (const component of plugin.plugin.components) {
      try {
        if (wanted(component, kinds)) mapped.push(component);
      } catch (error) {
        report(components, plugin.id, [pluginProblem(plugin, messageOf(error))]);
      }
    }
    if (!mapped.length) continue;
    let context: SubstitutionContext;
    try {
      context = await host.substitution(plugin);
    } catch (error) {
      report(components, plugin.id, [pluginProblem(plugin, messageOf(error))]);
      continue;
    }
    for (const component of mapped) {
      const item = items.get(`${plugin.id}\0${component.kind}\0${component.name}`);
      if (!item) continue;
      try {
        await mapComponent(host, components, { plugin, component, item, context });
      } catch (error) {
        report(components, plugin.id, [
          {
            level: 'warning',
            code: 'invalid-component',
            message: `${component.kind} "${component.name}" could not be loaded: ${messageOf(error)}`,
            component: { kind: component.kind, name: component.name },
          },
        ]);
      }
    }
  }
  return components;
}

/** Maps one wanted component into its list; mapping diagnostics join its plugin's. */
async function mapComponent(
  host: PluginHost,
  components: PluginComponents,
  input: {
    plugin: InstalledPlugin;
    component: MappedComponent;
    item: ResolvedItem;
    context: SubstitutionContext;
  },
): Promise<void> {
  const { plugin, component, item, context } = input;
  switch (component.kind) {
    case 'skill':
      components.skills.push({ item, value: await mapSkill(host, plugin, component, context) });
      return;
    case 'agent':
      components.agents.push({ item, value: mapAgent(plugin, component, context) });
      return;
    case 'mcp': {
      const { record, diagnostics } = mapMcp(plugin, component, context, item.enabled);
      report(components, plugin.id, diagnostics);
      if (record) components.mcp.push({ item, value: record });
      return;
    }
    case 'command':
    case 'trigger': {
      const { command, diagnostics } =
        component.kind === 'trigger' || isRuntimeCommand(component) || isViewCommand(component)
          ? mapDispatchCommand(plugin, component, item.enabled)
          : mapCommand(plugin, component, context, item.enabled);
      report(components, plugin.id, diagnostics);
      if (!command) return;
      const icon =
        component.kind === 'command' ? await componentIcon(host, plugin, component) : undefined;
      report(components, plugin.id, icon?.diagnostics ?? []);
      const value = icon?.icon ? { ...command, icon: icon.icon } : command;
      components.commands.push({ item, value });
      return;
    }
    default:
      unknownComponent(component);
  }
}

function pluginProblem(plugin: InstalledPlugin, message: string): PluginDiagnostic {
  return {
    level: 'error',
    code: 'invalid-component',
    message: `Plugin "${plugin.id}" could not be prepared: ${message}`,
  };
}

/** Resolves the plugins of `dataDir` now and maps the components of `kinds`. */
export async function currentPluginComponents(
  dataDir: string,
  kinds: readonly MappedKind[],
): Promise<{ view: PluginView; components: PluginComponents }> {
  const host = await PluginHost.for(dataDir);
  const view = await host.view();
  return { view, components: await mapPluginComponents(host, view, new Set(kinds)) };
}

/** Whether a run snapshot lets a run use the item of one mapped component. */
export function inSnapshot(snapshot: PluginRunSnapshot, item: ResolvedItem): boolean {
  return snapshot.items[item.kind].includes(item.name);
}
