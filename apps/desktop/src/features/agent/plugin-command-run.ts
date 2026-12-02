import type { SlotSubject } from '@atd/agent-contracts';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { emptyInput, type TaskInput } from '../../client/agent/task-schema';
import { showErrorToast, showToast } from '../../components/toast-store';
import i18n from '../../i18n';
import { openPluginView } from '../plugins/host-view/plugin-view-store';
import { serviceApi } from '../service/extension-writes';
import { showPanel } from './use-panel-window';

/**
 * Runs a plugin command that does not prompt (`dispatch`), wherever it was launched. A `runtime`
 * command (or a hotkey trigger listed as a command, C28) runs its function in its plugin's
 * runtime: it has no input step and opens no task, whatever the function shows is the plugin's,
 * and the panel stays as it was; a refusal (the runtime is untrusted, blocked or failed) shows as
 * a toast, after `failed`, which lets a launcher reveal the panel that shows it. A `view` command
 * opens its view in the panel overlay and shows the panel, never through the run route; the
 * quick panel opens its own view commands in its drill-down instead. A `surface` command is not
 * available yet and says so. `subject` is what an item menu entry was opened on; a view gets it in
 * its `load` context, with the input's text.
 */
export async function runPluginCommand(
  command: CommandDefinition,
  input: TaskInput = emptyInput(),
  failed?: () => void,
  subject?: SlotSubject,
): Promise<void> {
  if (command.dispatch === 'view') {
    const { pluginId, view } = command;
    // The service names the view of every view command; one without is not a view to open.
    if (pluginId === undefined || view === undefined) {
      failed?.();
      showToast({ kind: 'error', text: i18n.t('plugins:hostView.failure.title') });
      return;
    }
    const text = input.text.trim() ? input.text : undefined;
    openPluginView(
      { pluginId, view, context: { ...(subject ? { subject } : {}), ...(text ? { text } : {}) } },
      command.name,
    );
    await showPanel();
    return;
  }
  if (command.dispatch === 'surface') {
    showToast({ kind: 'info', text: i18n.t('plugins:hostView.surfaceUnavailable') });
    return;
  }
  try {
    await serviceApi().runPluginCommand(command.id, crypto.randomUUID(), input, subject);
  } catch (error) {
    failed?.();
    showErrorToast(error);
  }
}

/**
 * The panel's choice of command `id` from its launch row: a plugin command that does not prompt
 * runs in its plugin (or opens its view) at once, any other opens its input step (`choose`).
 */
export function chooseOrRunCommand(
  commands: readonly CommandDefinition[],
  id: string,
  choose: (id: string) => Promise<void>,
): void {
  const command = commands.find((candidate) => candidate.id === id);
  void (command?.dispatch !== undefined ? runPluginCommand(command) : choose(id));
}
