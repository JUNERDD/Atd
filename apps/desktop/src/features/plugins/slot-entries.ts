import { useMemo } from 'react';
import type { ContributionEntry, ContributionSlotId, SlotSubject } from '@atd/agent-contracts';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { showErrorToast } from '../../components/toast-store';
import { runPluginCommand } from '../agent/plugin-command-run';
import type { CommandOpener } from '../agent/transcript/use-offered-commands';
import { agentApi, useAgentCommands } from '../agent/use-agent';
import { useContributions } from './use-contributions';

/** A plugin command entry of a slot, as `GET /v1/ui/contributions` lists it. */
export type CommandEntry = Extract<ContributionEntry, { kind: 'command' }>;

/** A plugin entry a host can run: the entry and the command it runs. */
export interface PluginItem {
  kind: 'command';
  key: string;
  entry: CommandEntry;
  command: CommandDefinition;
}

/** One thing a slot shows, in its arranged order: a built-in by name, or a plugin entry. */
export type SlotItem = { kind: 'builtin'; key: string; name: string } | PluginItem;

/**
 * The entries `slot` shows, hidden ones left out, in their arranged order. A plugin entry is kept
 * only while the window's command list has its command enabled, so whatever a host draws runs.
 */
export function useSlotItems(slot: ContributionSlotId): readonly SlotItem[] {
  const entries = useContributions().entries(slot);
  const commands = useAgentCommands();
  return useMemo(() => {
    const byId = new Map(commands.map((command) => [command.id, command]));
    return entries.flatMap((entry): SlotItem[] => {
      if (entry.kind === 'builtin') return [{ kind: 'builtin', key: entry.key, name: entry.name }];
      const command = byId.get(entry.commandId);
      return command?.enabled ? [{ kind: 'command', key: entry.key, entry, command }] : [];
    });
  }, [entries, commands]);
}

/** The plugin entries among `items`, in order. */
export function pluginItems(items: readonly SlotItem[]): PluginItem[] {
  return items.filter((item) => item.kind === 'command');
}

/**
 * Runs a plugin entry that acts on no text (the panel header, the attach menu, a session's menu).
 * A prompt command launches the way its shortcut does: at once when it needs nothing, else through
 * its input step. Any other dispatch goes to its plugin (`runPluginCommand`), which runs it, opens
 * its view or says it is not available yet, with the `subject` an item menu was opened on.
 */
export function runEntry(command: CommandDefinition, subject?: SlotSubject): void {
  if (command.dispatch !== undefined) {
    void runPluginCommand(command, undefined, undefined, subject);
    return;
  }
  agentApi().launch(command.id).catch(showErrorToast);
}

/**
 * Runs a plugin entry on `text` (a turn's answer, selected answer text, a message), which stands
 * in for the selection the command reads. A prompt command opens through the conversation's
 * `open`er, as the user's own commands placed there do; any other dispatch goes to its plugin with
 * the text as its selection.
 */
export async function runEntryOnText(
  command: CommandDefinition,
  text: string,
  open: CommandOpener | undefined,
  origin: HTMLElement | null,
): Promise<void> {
  if (command.dispatch === undefined) {
    open?.(command, text, origin);
    return;
  }
  let input;
  try {
    input = (await agentApi().prepareWithText(command.id, text)).input;
  } catch (error) {
    showErrorToast(error);
    return;
  }
  await runPluginCommand(command, input);
}

/**
 * The plugin entries a place that runs them on text can offer: every non-prompt entry, and prompt
 * entries only while the conversation can open them (`open`).
 */
export function runnableOnText(
  items: readonly PluginItem[],
  open: CommandOpener | undefined,
): PluginItem[] {
  return items.filter((item) => open !== undefined || item.command.dispatch !== undefined);
}
