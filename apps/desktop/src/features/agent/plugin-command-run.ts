import type { CommandDefinition } from '../../client/agent/command-schema';
import { emptyInput, type TaskInput } from '../../client/agent/task-schema';
import { showErrorToast } from '../../components/toast-store';
import { serviceApi } from '../service/extension-writes';

/**
 * Runs a plugin command whose function runs in its plugin's runtime (`dispatch: 'runtime'`: a
 * `runtime`-handler command, or a hotkey trigger listed as a command, C28). It has no input step
 * and opens no task: whatever the function shows (a notification, a task of its own) is the
 * plugin's, and the panel stays as it was. A refusal (the runtime is untrusted, blocked or
 * failed) shows as a toast, after `failed`, which lets a launcher reveal the panel that shows it.
 */
export async function runPluginCommand(
  command: CommandDefinition,
  input: TaskInput = emptyInput(),
  failed?: () => void,
): Promise<void> {
  try {
    await serviceApi().runPluginCommand(command.id, crypto.randomUUID(), input);
  } catch (error) {
    failed?.();
    showErrorToast(error);
  }
}

/**
 * The panel's choice of command `id` from its launch row: a plugin command runs in its plugin at
 * once, any other opens its input step (`choose`).
 */
export function chooseOrRunCommand(
  commands: readonly CommandDefinition[],
  id: string,
  choose: (id: string) => Promise<void>,
): void {
  const command = commands.find((candidate) => candidate.id === id);
  void (command?.dispatch === 'runtime' ? runPluginCommand(command) : choose(id));
}
