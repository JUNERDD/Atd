import {
  defaultCommandOutput,
  defaultCommandPlacement,
  parse,
  ServiceCommandFullSchema,
  type ServiceCommandFull,
} from '@atd/agent-contracts';
import {
  installedItemName,
  type CommandComponent,
  type InstalledPlugin,
  type PluginDiagnostic,
  type TriggerComponent,
} from '@atd/plugin-kit';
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

/**
 * A plugin component that runs a function of its plugin's runtime, as the read-only service
 * command it is listed as (C28): a `runtime`-handler command, or a hotkey trigger, whose
 * suggested keys then go through the plugin shortcut suggestions like any plugin command's
 * (plugins/shortcut-suggestions.ts). It takes no input of its own and needs no model:
 * `dispatch: 'runtime'` makes the run route call the function (commands/plugin-dispatch.ts), and
 * `instructions` only says what it does. A name over the command limit is skipped with a warning.
 */
export function mapDispatchCommand(
  plugin: InstalledPlugin,
  component: RuntimeCommand | HotkeyTrigger,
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
  const fn = kind === 'trigger' ? component.fn : component.handler.fn;
  const label = kind === 'trigger' ? component.title : component.description;
  const describes = (label || `Runs ${fn} in ${plugin.id}.`).slice(0, 500);
  const command = parse(ServiceCommandFullSchema, {
    id: kind === 'trigger' ? triggerCommandId(name) : pluginCommandId(name),
    revision: 1,
    name,
    description: kind === 'trigger' ? describes : component.description.slice(0, 500),
    instructions: describes,
    enabled,
    shortcuts: [],
    templateId: null,
    input: { source: 'none', required: false, files: false, selection: false, clipboard: false },
    placement: defaultCommandPlacement('none'),
    output: defaultCommandOutput(),
    parameters: [],
    model: { mode: 'inherit' },
    thinkingLevel: 'inherit',
    tools: [],
    memory: 'inherit',
    migratedAt: null,
    pluginId: plugin.id,
    dispatch: 'runtime',
  });
  return { command, diagnostics: [] };
}
