import {
  defaultCommandOutput,
  defaultCommandPlacement,
  parse,
  ServiceCommandFullSchema,
  type CommandInput,
  type ServiceCommandFull,
} from '@atd/agent-contracts';
import {
  installedItemName,
  type CommandComponent,
  type InstalledPlugin,
  type PluginDiagnostic,
  type TriggerComponent,
} from '@atd/plugin-kit';
import { commandPlaces, placedInput } from './contributions/placements.js';
import { pluginCommandId } from './map-commands.js';

/** The service command name limit (commands.ts). */
const MAX_NAME = 120;

/** A hotkey trigger, the one trigger source that is listed as a command. */
export type HotkeyTrigger = TriggerComponent & { on: { kind: 'hotkey' } };

export function isHotkeyTrigger(component: TriggerComponent): component is HotkeyTrigger {
  return component.on.kind === 'hotkey';
}

/**
 * The id of the command a hotkey trigger is listed as. Item names are unique per kind only, so
 * the trigger's id is derived apart from a command of the same name.
 */
export function triggerCommandId(qualifiedName: string): string {
  return pluginCommandId(`trigger:${qualifiedName}`);
}

/** A runtime command component (`handler.kind === 'runtime'`). */
export type RuntimeCommand = CommandComponent & { handler: { kind: 'runtime' } };

/** A command that opens one of its plugin's views (`handler.kind === 'view'`). */
export type ViewCommand = CommandComponent & { handler: { kind: 'view' } };

/** A command that opens one of its plugin's surfaces (`handler.kind === 'surface'`). */
export type SurfaceCommand = CommandComponent & { handler: { kind: 'surface' } };

/** The components `mapDispatchCommand` lists: every command that does not prompt the agent. */
export type DispatchComponent = RuntimeCommand | ViewCommand | SurfaceCommand | HotkeyTrigger;

export function isDispatchComponent(
  component: CommandComponent | HotkeyTrigger,
): component is DispatchComponent {
  return component.kind === 'trigger' || component.handler.kind !== 'prompt';
}

/** What a dispatch command does, for its `instructions`. */
function describe(plugin: InstalledPlugin, component: DispatchComponent) {
  if (component.kind === 'trigger')
    return component.title || `Runs ${component.fn} in ${plugin.id}.`;
  const { handler } = component;
  if (handler.kind === 'view')
    return component.description || `Opens the view ${handler.view} of ${plugin.id}.`;
  if (handler.kind === 'surface')
    return component.description || `Opens the surface ${handler.surface} of ${plugin.id}.`;
  return component.description || `Runs ${handler.fn} in ${plugin.id}.`;
}

/** The `dispatch` fields of the command a component is listed as. */
function dispatchOf(component: DispatchComponent) {
  if (component.kind === 'trigger') return { dispatch: 'runtime' };
  const { handler } = component;
  if (handler.kind === 'view') return { dispatch: 'view', view: handler.view };
  if (handler.kind === 'surface') return { dispatch: 'surface', surface: handler.surface };
  return { dispatch: 'runtime' };
}

/**
 * A plugin component that does not prompt the agent, as the read-only service command it is
 * listed as (C28, C32): a `runtime`-handler command or a hotkey trigger, which runs a function of
 * the plugin's runtime (`dispatch: 'runtime'`, commands/plugin-dispatch.ts), a `view`-handler
 * command, which clients open as a host view (`dispatch: 'view'`), or a `surface`-handler command,
 * which clients open as a plugin surface (`dispatch: 'surface'`, plan T6). Hotkey triggers' suggested keys
 * go through the plugin shortcut suggestions like any plugin command's
 * (plugins/shortcut-suggestions.ts). It needs no model, and `instructions` only says what it
 * does. A command placed at a selection place reads the selection as its input
 * (contributions/placements.ts), which the function, view or overlay gets as text. A command's SF Symbol is
 * carried for the native places; a trigger has none. A name over the command limit is skipped
 * with a warning.
 */
export function mapDispatchCommand(
  plugin: InstalledPlugin,
  component: DispatchComponent,
  enabled: boolean,
): { command: ServiceCommandFull | null; diagnostics: PluginDiagnostic[] } {
  const name = installedItemName(plugin, component.name);
  const kind = component.kind;
  if (name.length > MAX_NAME)
    return {
      command: null,
      diagnostics: [
        {
          level: 'warning',
          code: 'invalid-component',
          message: `${kind === 'trigger' ? 'Trigger' : 'Command'} "${component.name}" is skipped: its name is longer than ${MAX_NAME} characters.`,
          component: { kind, name: component.name },
        },
      ],
    };
  const places = kind === 'trigger' ? undefined : commandPlaces(component);
  const describes = describe(plugin, component).slice(0, 500);
  const input: CommandInput = {
    source: 'none',
    required: false,
    files: false,
    selection: false,
    clipboard: false,
  };
  const command = parse(ServiceCommandFullSchema, {
    id: kind === 'trigger' ? triggerCommandId(name) : pluginCommandId(name),
    revision: 1,
    name,
    description: kind === 'trigger' ? describes : component.description.slice(0, 500),
    instructions: describes,
    enabled,
    shortcuts: [],
    templateId: null,
    input: places ? placedInput(input, places) : input,
    placement: places?.placement ?? defaultCommandPlacement('none'),
    output: defaultCommandOutput(),
    parameters: [],
    model: { mode: 'inherit' },
    thinkingLevel: 'inherit',
    tools: [],
    memory: 'inherit',
    migratedAt: null,
    pluginId: plugin.id,
    ...dispatchOf(component),
    ...(kind === 'trigger' || component.symbol === undefined ? {} : { symbol: component.symbol }),
  });
  return { command, diagnostics: places?.diagnostics ?? [] };
}
