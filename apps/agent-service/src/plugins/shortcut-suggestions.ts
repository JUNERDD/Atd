import type {
  PluginShortcutSuggestion,
  ServiceCommandFull,
  ShortcutCommand,
} from '@atd/agent-contracts';
import { canonicalAccelerator, assertShortcutsFree } from '../commands/shortcuts.js';
import { CommandStore } from '../commands/store.js';
import { LedgerNotFound } from '../ledger.js';
import { SettingsStore } from '../settings/store.js';
import { listPluginCommands } from './commands.js';
import { currentPluginComponents, type Mapped } from './components.js';
import { componentsOfKind } from './kind-components.js';
import { onPluginLifecycle, type PluginLifecycleEvent } from './lifecycle-events.js';
import {
  acceptedShortcutId,
  changeShortcutChoices,
  forgetPluginShortcutChoices,
  hasAcceptedShortcut,
  readShortcutChoices,
  type ShortcutChoice,
  type ShortcutChoices,
} from './shortcut-choices.js';

/**
 * Plugin shortcut suggestions (contracts plugin-shortcuts.ts): what each listed plugin command
 * suggests (a prompt or runtime command's `suggestedShortcut`, or a hotkey trigger's keys, which
 * is listed as a command, C25/C28), what the person decided, and the checks an acceptance runs. Accepted keys stay held while the command's item is
 * off (`commandHoldingShortcut`), so turning it back on can never collide; only declining, turning
 * the plugin off, removing it or an update that drops the suggestion gives them back.
 */

/** `suggested` canonical for this platform, or as written when this platform cannot register it. */
function canonicalOrRaw(suggested: string): string {
  try {
    return canonicalAccelerator(suggested);
  } catch {
    return suggested;
  }
}

/** The mapped plugin commands now, with the keys each one's plugin suggests, by command id. */
async function suggestionsNow(dataDir: string): Promise<{
  commands: Mapped<ServiceCommandFull>[];
  suggested: Map<string, string>;
}> {
  const { view, components } = await currentPluginComponents(dataDir, ['command']);
  const byItem = new Map<string, string>([
    ...componentsOfKind(view, 'command').flatMap(({ plugin, component }) =>
      component.suggestedShortcut === undefined
        ? []
        : [[`${plugin.id}\0command\0${component.name}`, component.suggestedShortcut] as const],
    ),
    ...componentsOfKind(view, 'trigger').flatMap(({ plugin, component }) =>
      component.on.kind === 'hotkey'
        ? [[`${plugin.id}\0trigger\0${component.name}`, component.on.shortcut] as const]
        : [],
    ),
  ]);
  const suggested = new Map<string, string>();
  for (const { item, value } of components.commands) {
    const keys = byItem.get(`${item.pluginId}\0${item.kind}\0${item.localName}`);
    if (keys !== undefined) suggested.set(value.id, canonicalOrRaw(keys));
  }
  return { commands: components.commands, suggested };
}

function suggestionOf(
  command: ServiceCommandFull,
  suggested: string | undefined,
  choices: ShortcutChoices,
): PluginShortcutSuggestion | null {
  const choice = choices.commands[command.id];
  const pluginId = command.pluginId;
  if (!pluginId) return null;
  if (choice?.decision === 'accepted' && choice.pluginId === pluginId)
    return {
      commandId: command.id,
      pluginId,
      ...(suggested === undefined ? {} : { suggested }),
      state: 'accepted',
      accepted: { shortcutId: acceptedShortcutId(command.id), accelerator: choice.accelerator },
    };
  if (suggested === undefined) return null;
  const declined = choice?.decision === 'declined' && choice.accelerator === suggested;
  return { commandId: command.id, pluginId, suggested, state: declined ? 'declined' : 'offered' };
}

/** Every plugin command's suggestion, in command-name order. */
export async function listPluginShortcutSuggestions(
  dataDir: string,
): Promise<PluginShortcutSuggestion[]> {
  const [{ commands, suggested }, choices] = await Promise.all([
    suggestionsNow(dataDir),
    readShortcutChoices(dataDir),
  ]);
  return commands
    .map(({ value }) => value)
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((command) => suggestionOf(command, suggested.get(command.id), choices) ?? []);
}

/**
 * The plugin commands holding accepted keys, for the shortcut checks of command and settings saves
 * and the release of app shortcuts an upgrade added; they hold them whether or not they are on.
 * Resolves the plugins only when some shortcut was accepted.
 */
export async function pluginShortcutHolders(dataDir: string): Promise<ShortcutCommand[]> {
  if (!hasAcceptedShortcut(await readShortcutChoices(dataDir))) return [];
  return (await listPluginCommands(dataDir)).filter((command) => command.shortcuts.length > 0);
}

/** Every command whose shortcuts hold keys: `saved`'s, and plugin commands' accepted ones. */
export async function shortcutHoldingCommands(
  dataDir: string,
  saved: CommandStore,
): Promise<ShortcutCommand[]> {
  return [...saved.list(), ...(await pluginShortcutHolders(dataDir))];
}

/**
 * Applies the person's decision on `commandId`'s suggestion. Accepting registers the suggested
 * keys once they are valid here (TypeError) and nothing else holds them (ConflictError), checked
 * like a command save; accepting again is a no-op. Declining remembers the keys turned down and
 * removes them if they were accepted. Announces the command-list change.
 */
export async function decidePluginShortcut(
  dataDir: string,
  commandId: string,
  decision: 'accept' | 'decline',
): Promise<void> {
  const { commands, suggested } = await suggestionsNow(dataDir);
  const command = commands.find(({ value }) => value.id === commandId)?.value;
  if (!command?.pluginId) throw new LedgerNotFound('Plugin command', commandId);
  const pluginId = command.pluginId;
  const keys = suggested.get(commandId);
  const changed = await changeShortcutChoices(dataDir, async (choices) => {
    const choice = choices.commands[commandId];
    if (decision === 'decline') {
      const accelerator = keys ?? (choice?.decision === 'accepted' ? choice.accelerator : null);
      if (accelerator === null)
        throw new TypeError('Invalid request: this command suggests no shortcut.');
      if (choice?.decision === 'declined' && choice.accelerator === accelerator)
        return { changed: false, result: false };
      choices.commands[commandId] = { pluginId, decision: 'declined', accelerator };
      return { changed: true, result: true };
    }
    if (keys === undefined)
      throw new TypeError('Invalid request: this command suggests no shortcut.');
    if (choice?.decision === 'accepted') return { changed: false, result: false };
    const accelerator = canonicalAccelerator(keys);
    const shortcut = { id: acceptedShortcutId(commandId), accelerator, name: '' };
    const [others, holders] = await Promise.all([
      otherHolders(dataDir, commandId),
      SettingsStore.readShortcutHolders(dataDir),
    ]);
    assertShortcutsFree(
      { ...command, enabled: true, shortcuts: [shortcut] },
      others,
      holders.shortcuts,
      holders.selectionToolbar,
    );
    choices.commands[commandId] = { pluginId, decision: 'accepted', accelerator };
    return { changed: true, result: true };
  });
  if (changed) CommandStore.announce(dataDir);
}

/** The commands holding keys other than `commandId`, which is about to take its own. */
async function otherHolders(dataDir: string, commandId: string): Promise<ShortcutCommand[]> {
  const holders = await shortcutHoldingCommands(dataDir, await CommandStore.load(dataDir));
  return holders.filter((command) => command.id !== commandId);
}

/**
 * Which of a plugin's choices a lifecycle change makes moot, or null for none: its accepted keys
 * when it is turned off (they are given back, and the suggestion is offered again once it is on),
 * every choice when it is removed, and, after an update, the choices of commands that no longer
 * suggest keys (the command is gone or stopped suggesting), so no shortcut stays registered for a
 * suggestion the plugin no longer makes.
 */
async function mootChoices(
  dataDir: string,
  event: PluginLifecycleEvent,
): Promise<((commandId: string, choice: ShortcutChoice) => boolean) | null> {
  switch (event.type) {
    case 'disabled':
      return (_commandId, choice) => choice.decision === 'accepted';
    case 'removed':
      return () => true;
    case 'installed': {
      const { commands } = await readShortcutChoices(dataDir);
      if (!Object.values(commands).some(({ pluginId }) => pluginId === event.pluginId)) return null;
      const { suggested } = await suggestionsNow(dataDir);
      return (commandId) => !suggested.has(commandId);
    }
    case 'reviewAccepted':
    case 'enabled':
    case 'residentGrant':
      return null;
  }
}

/**
 * Forgets the choices each plugin lifecycle change makes moot (`mootChoices`); answers the
 * unsubscribe. A plugin command's shortcut leaving changes the command list, so the shell
 * unregisters it.
 */
export function followPluginShortcutLifecycle(dataDir: string): () => void {
  return onPluginLifecycle(dataDir, async (event) => {
    const moot = await mootChoices(dataDir, event);
    if (moot && (await forgetPluginShortcutChoices(dataDir, event.pluginId, moot)))
      CommandStore.announce(dataDir);
  });
}
