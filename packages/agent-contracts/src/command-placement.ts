import { Type, type Static } from 'typebox';
import type { CommandInput } from './commands.js';
import { CONTRIBUTION_SLOTS, type ContributionSlotId } from './ui-slots.js';

/**
 * Where a command is offered beyond the command list, its shortcut and the launcher. Each place
 * hands the command what stands in for its input: the text selected in another app
 * (`selectionToolbar`), the text selected in a conversation's answers (`turnSelection`), a settled
 * turn's answer (`turnActions`), the screenshot being taken (`screenshotToolbar`), or the text
 * picked in a screenshot (`screenshotText`). Clients offer a command only where it is placed and
 * only while its input can take what that place hands it (`offeredAt`).
 */
export const CommandPlacementSchema = Type.Object(
  {
    /** The selection toolbar over text selected in other apps. */
    selectionToolbar: Type.Boolean(),
    /** The toolbar over text selected in a conversation's answers. */
    turnSelection: Type.Boolean(),
    /** A settled turn's actions, which run the command on the turn's answer. */
    turnActions: Type.Boolean(),
    /** The screenshot capture's command row, which runs the command on the screenshot. */
    screenshotToolbar: Type.Boolean(),
    /**
     * Text recognized in a screenshot (the capture editor's text mode and a long screenshot's
     * full-screen preview), which runs the command on the paragraphs picked there, or on all of
     * them, while the screenshot stays open; its answer lands on the screenshot or on the result
     * card beside it, as its output says.
     */
    screenshotText: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type CommandPlacement = Static<typeof CommandPlacementSchema>;
export type CommandPlace = keyof CommandPlacement;

/**
 * The placement of a command that never chose one (stored before placements existed, or created
 * without one), and the choice of a place it never chose (stored before the place existed): a
 * command that takes the selection as its input shows on the selection toolbar over other apps, as
 * every such command did before, and on text in a screenshot, one that takes a screenshot on the
 * screenshot toolbar, and none in a conversation until it is put there. A stored command that
 * chose its places before text in a screenshot existed follows its own selection toolbar choice
 * there instead, which the service fills in when it loads the command.
 */
export function defaultCommandPlacement(source: CommandInput['source']): CommandPlacement {
  return {
    selectionToolbar: source === 'selection',
    turnSelection: false,
    turnActions: false,
    screenshotToolbar: source === 'screenshot',
    screenshotText: source === 'selection',
  };
}

/** Whether a command reads the selection: as its input, or through the `{{selection}}` variable. */
export function readsSelection(input: CommandInput): boolean {
  return input.source === 'selection' || input.selection;
}

/**
 * Whether `place` can offer a command with `input` at all. The screenshot toolbar hands a command
 * the screenshot just taken, so its input must be a screenshot; every other place, text in a
 * screenshot included, hands it text that stands in for a selection, so it must read the selection.
 */
export function placeAvailable(input: CommandInput, place: CommandPlace): boolean {
  return place === 'screenshotToolbar' ? input.source === 'screenshot' : readsSelection(input);
}

/** Whether a client offers `command` at `place`: it is enabled, placed there and can run there. */
export function offeredAt(
  command: { enabled: boolean; input: CommandInput; placement: CommandPlacement },
  place: CommandPlace,
): boolean {
  return command.enabled && command.placement[place] && placeAvailable(command.input, place);
}

/** Plugin places that set a command's `CommandPlacement`; it then reads the selection as input. */
export const PLUGIN_NATIVE_PLACES = ['selectionToolbar', 'screenshotText'] as const;

/**
 * Where a plugin command can ask to be (plugin-kit `placements`), beyond the command list, its
 * shortcut and the launcher, which list every enabled command anyway:
 * - `selectionToolbar` and `screenshotText` set its `CommandPlacement` (`PLUGIN_NATIVE_PLACES`);
 * - a contribution slot (`ui-slots.ts`: `slash`, `composerAttach`, `panelHeader`,
 *   `itemMenu:<entity>`, `turnActions`, `turnSelection`, `userMessage`, and `mention` for a command
 *   that opens a view) lists it in `GET /v1/ui/contributions`;
 * - `statusItems` makes it its plugin's default menu bar item (`/v1/status-items`).
 * The service reports any other place on the plugin and ignores it.
 */
export type PluginCommandPlace =
  | (typeof PLUGIN_NATIVE_PLACES)[number]
  | ContributionSlotId
  | 'statusItems';

const PLUGIN_COMMAND_PLACES: readonly PluginCommandPlace[] = [
  ...PLUGIN_NATIVE_PLACES,
  ...CONTRIBUTION_SLOTS,
  'statusItems',
];

/** The place a plugin's `placements` entry names, or undefined for one the host does not have. */
export function pluginCommandPlace(place: string): PluginCommandPlace | undefined {
  return PLUGIN_COMMAND_PLACES.find((known) => known === place);
}
