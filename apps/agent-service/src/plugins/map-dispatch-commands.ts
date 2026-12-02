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

export function isRuntimeCommand(component: CommandComponent): component is RuntimeCommand {
  return component.handler.kind === 'runtime';
}

/** A command that opens one of its plugin's views (`handler.kind === 'view'`). */
export type ViewCommand = CommandComponent & { handler: { kind: 'view' } };

export function isViewCommand(component: CommandComponent): component is ViewCommand {
  return component.handler.kind === 'view';
}

/** What a dispatch command does, for its `instructions`. */
function describe(
  plugin: InstalledPlugin,
  component: RuntimeCommand | ViewCommand | HotkeyTrigger,
) {
  if (component.kind === 'trigger')
    return component.title || `Runs ${component.fn} in ${plugin.id}.`;
  if (component.handler.kind === 'view')
    return component.description || `Opens the view ${component.handler.view} of ${plugin.id}.`;
  return component.description || `Runs ${component.handler.fn} in ${plugin.id}.`;
}

/**
 * A plugin component that does not prompt the agent, as the read-only service command it is
 * listed as (C28, C32): a `runtime`-handler command or a hotkey trigger, which runs a function of
 * the plugin's runtime (`dispatch: 'runtime'`, commands/plugin-dispatch.ts), or a `view`-handler
 * command, which clients open as a host view (`dispatch: 'view'`). Hotkey triggers' suggested keys
 * go through the plugin shortcut suggestions like any plugin command's
 * (plugins/shortcut-suggestions.ts). It needs no model, and `instructions` only says what it
 * does. A command placed at a selection place reads the selection as its input
 * (contributions/placements.ts), which the function or view gets as text. A command's SF Symbol is
 * carried for the native places; a trigger has none. A name over the command limit is skipped
 * with a warning.
 */
export function mapDispatchCommand(
  plugin: InstalledPlugin,
  component: RuntimeCommand | ViewCommand | HotkeyTrigger,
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
  const target =
    kind !== 'trigger' && component.handler.kind === 'view'
      ? { dispatch: 'view', view: component.handler.view }
      : { dispatch: 'runtime' };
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
    ...target,
    ...(kind === 'trigger' || component.symbol === undefined ? {} : { symbol: component.symbol }),
  });
  return { command, diagnostics: places?.diagnostics ?? [] };
}
