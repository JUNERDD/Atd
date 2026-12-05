import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { ServiceCommandFull } from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { atomicWrite } from '../config.js';
import { pluginHostPath } from './host.js';

/**
 * What the person decided about plugins' suggested shortcuts (contracts plugin-shortcuts.ts),
 * keyed by plugin command id and kept by the host beside the plugin store, never in
 * `commands.json`. An accepted choice is the command's one shortcut: `withAcceptedShortcut` adds
 * it wherever plugin commands are listed or found, so the shell registers it and a shortcut
 * launch finds it like a saved command's. A declined choice keeps the keys turned down, so the
 * same suggestion is not offered again while a different one is.
 */
const ChoiceSchema = Type.Object(
  {
    pluginId: Type.String({ minLength: 1, maxLength: 128 }),
    decision: Type.Union([Type.Literal('accepted'), Type.Literal('declined')]),
    /** Canonical keys once accepted; declined keys as the plugin wrote them when invalid here. */
    accelerator: Type.String({ minLength: 1, maxLength: 100 }),
  },
  { additionalProperties: false },
);
export type ShortcutChoice = Static<typeof ChoiceSchema>;

const ChoicesFileSchema = Type.Object(
  {
    version: Type.Literal(1),
    commands: Type.Record(Type.String(), ChoiceSchema),
  },
  { additionalProperties: false },
);
export type ShortcutChoices = Static<typeof ChoicesFileSchema>;

function choicesFile(dataDir: string): string {
  return pluginHostPath(dataDir, 'shortcut-suggestions.json');
}

/** Every decision, or none before the first one. A file that is not one is refused, not reset. */
export async function readShortcutChoices(dataDir: string): Promise<ShortcutChoices> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(choicesFile(dataDir), 'utf8'));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return { version: 1, commands: {} };
    throw new Error('Plugin shortcut choices could not be read. The original file is preserved.');
  }
  if (!Value.Check(ChoicesFileSchema, raw))
    throw new Error('Plugin shortcut choices could not be read. The original file is preserved.');
  return raw;
}

/** Pending changes per file, so decisions and lifecycle cleanups apply one at a time. */
const chains = new Map<string, Promise<unknown>>();

/**
 * Runs `change` on the current choices and writes them when it answers `changed`, after every
 * earlier change of the same profile settled. Answers what `change` answered.
 */
export function changeShortcutChoices<T>(
  dataDir: string,
  change: (choices: ShortcutChoices) => Promise<{ changed: boolean; result: T }>,
): Promise<T> {
  const file = choicesFile(dataDir);
  const run = (chains.get(file) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const choices = await readShortcutChoices(dataDir);
      const { changed, result } = await change(choices);
      if (changed) await atomicWrite(file, choices);
      return result;
    });
  chains.set(file, run);
  void run
    .finally(() => {
      if (chains.get(file) === run) chains.delete(file);
    })
    .catch(() => undefined);
  return run;
}

/**
 * The shell registration id of a plugin command's accepted shortcut: fixed by the command id, so
 * it stays the same across restarts and plugin updates, and a hash rather than the command id,
 * which the toolbar launches by and must never read as a shortcut.
 */
export function acceptedShortcutId(commandId: string): string {
  return `plugin-shortcut-${createHash('sha256').update(commandId).digest('hex').slice(0, 32)}`;
}

/** `command` with its accepted shortcut as its one shortcut; the same object without one. */
export function withAcceptedShortcut(
  choices: ShortcutChoices,
  command: ServiceCommandFull,
): ServiceCommandFull {
  const choice = choices.commands[command.id];
  if (choice?.decision !== 'accepted' || choice.pluginId !== command.pluginId) return command;
  return {
    ...command,
    shortcuts: [
      {
        id: acceptedShortcutId(command.id),
        accelerator: choice.accelerator,
        name: '',
        arguments: {},
      },
    ],
  };
}

/** Whether any plugin command has an accepted shortcut, without resolving the plugins. */
export function hasAcceptedShortcut(choices: ShortcutChoices): boolean {
  return Object.values(choices.commands).some((choice) => choice.decision === 'accepted');
}

/**
 * Forgets the choices of `pluginId` that `forget` picks, and answers whether a registered shortcut
 * (an accepted choice) went away. The plugin lifecycle picks them (`followPluginShortcutLifecycle`).
 */
export function forgetPluginShortcutChoices(
  dataDir: string,
  pluginId: string,
  forget: (commandId: string, choice: ShortcutChoice) => boolean,
): Promise<boolean> {
  return changeShortcutChoices(dataDir, async (choices) => {
    let changed = false;
    let unregistered = false;
    for (const [commandId, choice] of Object.entries(choices.commands)) {
      if (choice.pluginId !== pluginId || !forget(commandId, choice)) continue;
      delete choices.commands[commandId];
      changed = true;
      unregistered ||= choice.decision === 'accepted';
    }
    return { changed, result: unregistered };
  });
}
