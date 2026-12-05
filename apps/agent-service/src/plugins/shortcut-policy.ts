import {
  DEFAULT_SHORTCUTS,
  effectiveAccelerator,
  parseAccelerator,
  selectionToolbarDoubleTap,
  type ShortcutCommand,
} from '@atd/agent-contracts';
import type { ShortcutPolicy } from '@atd/plugin-kit';
import type { Logger } from '../logging.js';
import { SettingsStore, type ShortcutHolders } from '../settings/store.js';
import { DEFAULT_SELECTION_TOOLBAR } from '../settings/upgrade.js';

/**
 * How plugin-kit compares a plugin's suggested shortcuts (command `suggestedShortcut`, hotkey
 * triggers) with the shortcut namespace (contracts shortcuts.ts), on the platform whose shell
 * registers them, which is the service's own. A suggestion's keys are what it presses once
 * validated as a global shortcut (`parseAccelerator`, double-taps allowed), and one this platform
 * cannot register has none. The application actions, every enabled command's shortcuts and the
 * selection toolbar's double-tap hold their keys first, as they do against each other.
 */
export function pluginShortcutPolicy(
  holders: ShortcutHolders,
  commands: readonly ShortcutCommand[],
  platform: string = process.platform,
): ShortcutPolicy {
  const held = [
    ...Object.values(holders.shortcuts),
    ...commands
      .filter((command) => command.enabled)
      .flatMap((command) => command.shortcuts.map((shortcut) => shortcut.accelerator)),
    selectionToolbarDoubleTap(holders.selectionToolbar) ?? '',
  ].filter((accelerator) => accelerator !== '');
  return {
    reserved: [...new Set(held.map((accelerator) => effectiveAccelerator(accelerator, platform)))],
    keyOf(shortcut) {
      try {
        const canonical = parseAccelerator(shortcut, true, platform, { allowDoubleTap: true });
        return effectiveAccelerator(canonical, platform);
      } catch {
        return null;
      }
    },
  };
}

/**
 * The policy for the profile at `dataDir` now. Settings that cannot be read are reported and the
 * defaults stand in for them, as they do before any client wrote settings, so a broken settings
 * file never hides the plugin catalog.
 */
export async function readPluginShortcutPolicy(
  dataDir: string,
  commands: readonly ShortcutCommand[],
  log: Logger,
): Promise<ShortcutPolicy> {
  const holders = await SettingsStore.readShortcutHolders(dataDir).catch(
    (error: unknown): ShortcutHolders => {
      log.warn('Shortcut settings could not be read for plugin shortcut checks.', {
        error: error instanceof Error ? error.message : String(error),
      });
      return { shortcuts: DEFAULT_SHORTCUTS, selectionToolbar: DEFAULT_SELECTION_TOOLBAR };
    },
  );
  return pluginShortcutPolicy(holders, commands);
}
