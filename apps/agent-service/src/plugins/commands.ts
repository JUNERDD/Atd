import type { ServiceCommandFull } from '@atd/agent-contracts';
import { ConflictError } from '../errors.js';
import { currentPluginComponents, type Mapped } from './components.js';
import { PluginHost } from './host.js';
import { readShortcutChoices, withAcceptedShortcut } from './shortcut-choices.js';

/**
 * Installed plugins' commands as the command routes serve them (B3): listed beside the user's
 * saved commands with their `pluginId`, read-only except for `enabled`, which is the plugin
 * item's switch. They are never written to `commands.json`. Their only shortcut is one the person
 * accepted from the plugin's suggestion (plugins/shortcut-choices.ts).
 */
export async function listPluginCommands(dataDir: string): Promise<ServiceCommandFull[]> {
  const [{ components }, choices] = await Promise.all([
    currentPluginComponents(dataDir, ['command']),
    readShortcutChoices(dataDir),
  ]);
  return components.commands
    .map(({ value }) => withAcceptedShortcut(choices, value))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The plugin command `id` with its resolved item (its plugin and local name), or null. */
export async function findPluginCommand(
  dataDir: string,
  id: string,
): Promise<Mapped<ServiceCommandFull> | null> {
  const [{ components }, choices] = await Promise.all([
    currentPluginComponents(dataDir, ['command']),
    readShortcutChoices(dataDir),
  ]);
  const found = components.commands.find(({ value }) => value.id === id);
  return found ? { item: found.item, value: withAcceptedShortcut(choices, found.value) } : null;
}

/** JSON with object keys sorted, so equal commands compare equal whatever their key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}

/** The definition without the switch and what the service computes or records beside it. */
function withoutState(
  command: ServiceCommandFull,
): Omit<ServiceCommandFull, 'enabled' | 'migratedAt' | 'lastArguments'> {
  const {
    enabled: _enabled,
    migratedAt: _migratedAt,
    lastArguments: _lastArguments,
    ...rest
  } = command;
  return rest;
}

/**
 * Applies a full-replace update to a plugin command. Only `enabled` may change; it goes to the
 * plugin item's switch. Answers the command as the catalog now resolves it (still off while its
 * plugin is off).
 */
export async function updatePluginCommand(
  dataDir: string,
  { item, value: current }: Mapped<ServiceCommandFull>,
  next: ServiceCommandFull,
  expectedRevision: number,
): Promise<ServiceCommandFull> {
  if (expectedRevision !== current.revision)
    throw new ConflictError('This command changed. Reload before saving.');
  if (canonical(withoutState(next)) !== canonical(withoutState(current)))
    throw new TypeError(
      'Invalid data: commands from a plugin are read-only; only turning them on or off is allowed.',
    );
  const host = await PluginHost.for(dataDir);
  // A hotkey trigger is listed as a command (C28); its switch is the trigger item's.
  await host.installer.setItemEnabled(
    item.pluginId,
    `${item.kind}:${item.localName}`,
    next.enabled,
  );
  return (await findPluginCommand(dataDir, current.id))?.value ?? current;
}
