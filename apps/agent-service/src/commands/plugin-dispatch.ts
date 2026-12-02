import type { ServiceCommandFull, TaskInput } from '@atd/agent-contracts';
import type { ResolvedItem } from '@atd/plugin-kit';
import { ConflictError } from '../errors.js';
import { LedgerNotFound } from '../ledger.js';
import type { Mapped } from '../plugins/components.js';
import { PluginHost, type PluginView } from '../plugins/host.js';
import { componentsOfKind } from '../plugins/kind-components.js';
import { PluginDispatcher, type Dispatch } from '../plugins/triggers/dispatcher.js';

/**
 * What a `runtime`-handler command's function receives (SDK `commands`): the text the person
 * typed after the command and its argument values. Selection, clipboard and files stay with the
 * person; the function asks for them through its capabilities.
 */
export interface RuntimeCommandInput {
  text: string;
  args: TaskInput['arguments'];
}

function commandDispatch(view: PluginView, item: ResolvedItem, input: TaskInput): Dispatch {
  const found = componentsOfKind(view, 'command').find(
    ({ plugin, component }) => plugin.id === item.pluginId && component.name === item.localName,
  );
  if (!found) throw new LedgerNotFound('Command', item.localName);
  const { handler, name } = found.component;
  // View and surface handlers are not listed as commands yet (C28); their hosts come with T5/T6.
  if (handler.kind !== 'runtime')
    throw new ConflictError(
      `This command opens a plugin ${handler.kind}, which is not available yet.`,
    );
  const commandInput: RuntimeCommandInput = { text: input.text, args: input.arguments };
  return {
    pluginId: item.pluginId,
    item: `command:${name}`,
    source: 'command',
    target: { kind: 'command', name: handler.fn },
    input: commandInput,
  };
}

function hotkeyDispatch(view: PluginView, item: ResolvedItem): Dispatch {
  const found = componentsOfKind(view, 'trigger').find(
    ({ plugin, component }) => plugin.id === item.pluginId && component.name === item.localName,
  );
  if (!found || found.component.on.kind !== 'hotkey')
    throw new LedgerNotFound('Trigger', item.localName);
  return {
    pluginId: item.pluginId,
    item: `trigger:${found.component.name}`,
    source: 'hotkey',
    target: { kind: 'trigger', name: found.component.fn },
    input: { on: 'hotkey' },
  };
}

/**
 * Runs a plugin command whose handler is a function of its plugin's runtime (`dispatch:
 * 'runtime'`, C28): a `runtime`-handler command gets `RuntimeCommandInput`, and a hotkey trigger
 * listed as a command gets `{on: 'hotkey'}`. Answers once the function returned; no task opens
 * for it (whatever tasks the function creates are its own). A turned-off command is a conflict;
 * runtime failures reject with `RuntimeFailure` for `answeringRuntimeFailures`.
 */
export async function dispatchPluginCommand(
  dataDir: string,
  { item, value: command }: Mapped<ServiceCommandFull>,
  input: TaskInput,
): Promise<{ dispatched: true }> {
  if (!command.enabled) throw new ConflictError('This command is disabled. Enable it first.');
  const view = await (await PluginHost.for(dataDir)).view();
  const dispatch =
    item.kind === 'trigger' ? hotkeyDispatch(view, item) : commandDispatch(view, item, input);
  await PluginDispatcher.for(dataDir).run(dispatch);
  return { dispatched: true };
}
