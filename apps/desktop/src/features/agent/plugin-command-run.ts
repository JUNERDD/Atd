import type { PluginOpenContext, SlotSubject } from '@atd/agent-contracts';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { emptyInput, type TaskInput } from '../../client/agent/task-schema';
import { showErrorToast, showToast } from '../../components/toast-store';
import i18n from '../../i18n';
import { openPluginView } from '../plugins/host-view/plugin-view-store';
import { openPluginSurface } from '../plugins/surfaces/open-plugin-surface';
import { serviceApi } from '../service/extension-writes';
import { showPanel } from './use-panel-window';

/** What a view or surface a command opens acts on: the item menu's subject and the input's text. */
function openContext(input: TaskInput, subject: SlotSubject | undefined): PluginOpenContext {
  const text = input.text.trim() ? input.text : undefined;
  return { ...(subject ? { subject } : {}), ...(text ? { text } : {}) };
}

/**
 * Runs a plugin command that does not prompt (`dispatch`), wherever it was launched. A `runtime`
 * command (or a hotkey trigger listed as a command, C28) runs its function in its plugin's
 * runtime: it has no input step and opens no task, whatever the function shows is the plugin's,
 * and the panel stays as it was; a refusal (the runtime is untrusted, blocked or failed) shows as
 * a toast, after `failed`, which lets a launcher reveal the panel that shows it. A `view` command
 * opens its view in the panel overlay and shows the panel, never through the run route; the
 * quick panel opens its own view commands in its drill-down instead. A `surface` command opens its
 * surface where its type shows (`openPluginSurface`): an overlay in the panel overlay, a window or
 * panel through the shell; a surface that cannot open shows why as a toast, after `failed`.
 * `subject` is what an item menu entry was opened on; a view gets it in its `load` context, an
 * overlay in its initialize context, each with the input's text.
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
    openPluginView({ pluginId, view, context: openContext(input, subject) }, command.name);
    await showPanel('command');
    return;
  }
  if (command.dispatch === 'surface') {
    const { pluginId, surface } = command;
    try {
      // The service names the surface of every surface command; one without opens nothing.
      if (pluginId === undefined || surface === undefined)
        throw new Error(i18n.t('plugins:surface.notOpenable'));
      await openPluginSurface(
        pluginId,
        surface,
        openContext(input, subject),
        command.name,
        'command',
      );
    } catch (error) {
      failed?.();
      showErrorToast(error);
    }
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
