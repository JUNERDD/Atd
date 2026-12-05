import {
  ADDED_SHORTCUT_ACTIONS,
  effectiveAccelerator,
  selectionToolbarDoubleTap,
  type SelectionToolbarGesture,
} from './shortcuts.js';
import type { ShortcutBindingsWire } from './workspace.js';

/**
 * Which command, application action or gesture already holds a shortcut's keys, shared by the
 * service (refusing a save) and the web client (explaining a conflict before one).
 */

/**
 * A command as the shortcut rules read it. `pluginId` marks a plugin's command, whose only
 * shortcut is one the person accepted from the plugin's suggestion; it holds those keys whether or
 * not the command is on, so turning it back on can never collide (`commandHoldingShortcut`).
 */
export interface ShortcutCommand {
  id: string;
  name: string;
  enabled: boolean;
  shortcuts: ReadonlyArray<{ id: string; accelerator: string; name: string }>;
  pluginId?: string;
}

/** A command's shortcut that holds some keys, with the command that owns it. */
export interface HeldShortcut {
  command: ShortcutCommand;
  shortcut: ShortcutCommand['shortcuts'][number];
}

/**
 * The shortcut of an enabled command, other than the shortcut with `exceptShortcutId`, that
 * presses the same keys as `accelerator` on `platform`; undefined when none does. Shortcuts
 * without keys hold nothing, and a disabled command's shortcuts are not registered, so they hold
 * nothing either, except a plugin command's accepted shortcut, which stays reserved while the
 * command is off. Another shortcut of the same command counts like any other.
 */
export function commandHoldingShortcut(
  accelerator: string,
  commands: ReadonlyArray<ShortcutCommand>,
  platform: string,
  exceptShortcutId?: string,
): HeldShortcut | undefined {
  const pressed = effectiveAccelerator(accelerator, platform);
  for (const command of commands) {
    if (!command.enabled && command.pluginId === undefined) continue;
    const shortcut = command.shortcuts.find(
      (item) =>
        item.id !== exceptShortcutId &&
        item.accelerator !== '' &&
        effectiveAccelerator(item.accelerator, platform) === pressed,
    );
    if (shortcut) return { command, shortcut };
  }
  return undefined;
}

/**
 * `bindings` with each action an upgrade added (`ADDED_SHORTCUT_ACTIONS`) left without keys where
 * another action or a command's shortcut that holds keys (`commandHoldingShortcut`, a plugin
 * command's accepted one included) already presses its keys on `platform`; the same object when
 * none is. Saves refuse such a collision on both sides, so only an upgrade (the new
 * action's default) leaves one to release, and the older holder keeps its keys.
 */
export function withTakenAddedShortcutsReleased(
  bindings: ShortcutBindingsWire,
  commands: ReadonlyArray<ShortcutCommand>,
  platform: string,
): ShortcutBindingsWire {
  let next = bindings;
  for (const action of ADDED_SHORTCUT_ACTIONS) {
    const keys = next[action];
    if (!keys) continue;
    const pressed = effectiveAccelerator(keys, platform);
    const byAction = Object.entries(next).some(
      ([other, value]) =>
        other !== action && value !== '' && effectiveAccelerator(value, platform) === pressed,
    );
    if (byAction || commandHoldingShortcut(keys, commands, platform))
      next = { ...next, [action]: '' };
  }
  return next;
}

/**
 * What already holds a shortcut: an application action, an enabled command's shortcut (named by
 * the command and the shortcut's own name, empty when the person gave none), a plugin command's
 * shortcut the person accepted from its plugin, or the gesture the selection toolbar's `toggle`
 * mode watches (`selectionToolbarDoubleTap`).
 */
export type ShortcutHolder =
  | { kind: 'app'; action: keyof ShortcutBindingsWire }
  | {
      kind: 'command';
      id: string;
      name: string;
      shortcutId: string;
      shortcutName: string;
      accelerator: string;
    }
  | {
      kind: 'plugin';
      pluginId: string;
      id: string;
      name: string;
      shortcutId: string;
      accelerator: string;
    }
  | { kind: 'selectionToolbar' };

/**
 * The application action, else the enabled command's shortcut other than `exceptShortcutId`, that
 * presses the same keys as `accelerator` on `platform`; null when neither does. An action without
 * keys holds nothing. For the selection toolbar's own gesture, and as the shared part of
 * `commandShortcutHolder`.
 */
export function shortcutHolder(
  accelerator: string,
  appShortcuts: ShortcutBindingsWire,
  commands: ReadonlyArray<ShortcutCommand>,
  platform: string,
  exceptShortcutId?: string,
): Exclude<ShortcutHolder, { kind: 'selectionToolbar' }> | null {
  const pressed = effectiveAccelerator(accelerator, platform);
  for (const [action, value] of Object.entries(appShortcuts) as Array<
    [keyof ShortcutBindingsWire, string]
  >)
    if (value !== '' && effectiveAccelerator(value, platform) === pressed)
      return { kind: 'app', action };
  const held = commandHoldingShortcut(accelerator, commands, platform, exceptShortcutId);
  if (!held) return null;
  const { command, shortcut } = held;
  return command.pluginId === undefined
    ? {
        kind: 'command',
        id: command.id,
        name: command.name,
        shortcutId: shortcut.id,
        shortcutName: shortcut.name,
        accelerator: shortcut.accelerator,
      }
    : {
        kind: 'plugin',
        pluginId: command.pluginId,
        id: command.id,
        name: command.name,
        shortcutId: shortcut.id,
        accelerator: shortcut.accelerator,
      };
}

/**
 * The application action, the selection toolbar's double-tap or another enabled command's
 * shortcut (this command's other shortcuts included) that already holds `shortcut`'s keys on
 * `platform`, in that order; null when they are free or the shortcut has no keys. `commands`
 * should hold the command as it is about to be saved. Only the OS can tell whether another
 * application holds the keys; the desktop learns that when it registers the shortcut.
 */
export function commandShortcutHolder(
  shortcut: { id: string; accelerator: string },
  appShortcuts: ShortcutBindingsWire,
  commands: ReadonlyArray<ShortcutCommand>,
  platform: string,
  selectionToolbar: SelectionToolbarGesture,
): ShortcutHolder | null {
  if (!shortcut.accelerator) return null;
  const holder = shortcutHolder(
    shortcut.accelerator,
    appShortcuts,
    commands,
    platform,
    shortcut.id,
  );
  if (holder?.kind === 'app') return holder;
  if (shortcut.accelerator === selectionToolbarDoubleTap(selectionToolbar))
    return { kind: 'selectionToolbar' };
  return holder;
}
