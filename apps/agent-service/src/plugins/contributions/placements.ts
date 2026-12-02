import {
  defaultCommandPlacement,
  pluginCommandPlace,
  type CommandInput,
  type CommandPlacement,
  type ContributionSlotId,
} from '@atd/agent-contracts';
import type { CommandComponent, PluginDiagnostic } from '@atd/plugin-kit';

/**
 * Where a plugin command asked to be (its `placements`, plugin-kit), sorted into what the host
 * does with each (`PluginCommandPlace`): the selection places set the command's
 * `CommandPlacement`, contribution slots list it in `/v1/ui/contributions`, and `statusItems`
 * makes it its plugin's default menu bar item. A place that does not fit the command is reported
 * on its plugin and ignored.
 */

/** Places that list every enabled command anyway; naming them is harmless. */
const ALWAYS_LISTED = new Set(['launchRow', 'miniPanel']);

export interface CommandPlaces {
  /** The selection places, as the command's placement (all false without one). */
  placement: CommandPlacement;
  /** Whether a selection place made the command read the selection as its input. */
  readsSelection: boolean;
  slots: ContributionSlotId[];
  statusItem: boolean;
  diagnostics: PluginDiagnostic[];
}

/** Whether the command can take the text a selection place hands it. */
function takesText(component: CommandComponent): boolean {
  if (component.handler.kind !== 'prompt') return true;
  return component.segments.some((segment) => segment.type === 'arguments');
}

export function commandPlaces(component: CommandComponent): CommandPlaces {
  const found: CommandPlaces = {
    placement: defaultCommandPlacement('none'),
    readsSelection: false,
    slots: [],
    statusItem: false,
    diagnostics: [],
  };
  const skip = (place: string, why: string) =>
    found.diagnostics.push({
      level: 'warning',
      code: 'invalid-component',
      message: `Command "${component.name}" is not placed in "${place}": ${why}.`,
      component: { kind: 'command', name: component.name },
    });
  for (const id of component.placements) {
    if (ALWAYS_LISTED.has(id)) continue;
    const place = pluginCommandPlace(id);
    if (place === undefined) {
      skip(id, 'Atd has no such place');
    } else if (place === 'selectionToolbar' || place === 'screenshotText') {
      if (!takesText(component)) {
        skip(id, 'its prompt takes no input ($ARGUMENTS) for the selected text');
        continue;
      }
      found.placement[place] = true;
      found.readsSelection = true;
    } else if (place === 'statusItems') {
      found.statusItem = true;
    } else if (place === 'mention' && component.handler.kind !== 'view') {
      skip(id, 'only a command that opens a view can list items there');
    } else if (!found.slots.includes(place)) {
      found.slots.push(place);
    }
  }
  return found;
}

/** The input of a command that `places` made read the selection, else `input` unchanged. */
export function placedInput(input: CommandInput, places: CommandPlaces): CommandInput {
  return places.readsSelection ? { ...input, source: 'selection' } : input;
}
