import type { FastifyReply } from 'fastify';
import type {
  CommandRunRequest,
  ServiceCommandFull,
  SlotSubject,
  TaskInput,
} from '@atd/agent-contracts';
import type { ResolvedItem } from '@atd/plugin-kit';
import { ConflictError } from '../errors.js';
import { LedgerNotFound } from '../ledger.js';
import type { Mapped } from '../plugins/components.js';
import { PluginHost, type PluginView } from '../plugins/host.js';
import { componentsOfKind } from '../plugins/kind-components.js';
import { answeringRuntimeFailures } from '../plugins/runtime/http-failure.js';
import { PluginDispatcher, type Dispatch } from '../plugins/triggers/dispatcher.js';

/**
 * What a `runtime`-handler command's function receives (SDK `commands`): the text the person
 * typed after the command and its argument values, the selected text a selection place handed it
 * (empty elsewhere), and the session an item menu ran it on. Clipboard and files stay with the
 * person; the function asks for them through its capabilities.
 */
export interface RuntimeCommandInput {
  text: string;
  args: TaskInput['arguments'];
  selection: string;
  subject?: SlotSubject;
}

function commandDispatch(
  view: PluginView,
  item: ResolvedItem,
  input: TaskInput,
  subject: SlotSubject | undefined,
): Dispatch {
  const found = componentsOfKind(view, 'command').find(
    ({ plugin, component }) => plugin.id === item.pluginId && component.name === item.localName,
  );
  if (!found) throw new LedgerNotFound('Command', item.localName);
  const { handler, name } = found.component;
  // A view or surface command never reaches here (`answerDispatchCommand`); a stale id might.
  if (handler.kind !== 'runtime')
    throw new ConflictError(`This command opens a plugin ${handler.kind}; it does not run.`);
  const commandInput: RuntimeCommandInput = {
    text: input.text,
    args: input.arguments,
    selection: input.selection,
    ...(subject === undefined ? {} : { subject }),
  };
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

/** Per dataDir and plugin, how many runs the user started are in flight (`userCommandRunning`). */
const running = new Map<string, number>();
const runningKey = (dataDir: string, pluginId: string) => `${dataDir}\0${pluginId}`;

/**
 * Whether a command of `pluginId` that the user started (a `/run` of a `dispatch: 'runtime'`
 * command or hotkey trigger) is running now, from its call's start to its answer: the window in
 * which the plugin's runtime may open its own UI (`ui.open`, C37 U6). Triggers, events and
 * background work never open one; a runtime call made by other code of the same plugin during
 * that window is not told apart, since a capability call does not name the function it runs in.
 */
export function userCommandRunning(dataDir: string, pluginId: string): boolean {
  return (running.get(runningKey(dataDir, pluginId)) ?? 0) > 0;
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
  mapped: Mapped<ServiceCommandFull>,
  input: TaskInput,
  subject?: SlotSubject,
): Promise<{ dispatched: true }> {
  await runPluginHandler(dataDir, mapped, input, subject);
  return { dispatched: true };
}

/** In-process callers may consume the function's actual return. The public run route never does. */
export async function runPluginHandler(
  dataDir: string,
  { item, value: command }: Mapped<ServiceCommandFull>,
  input: TaskInput,
  subject: SlotSubject | undefined,
  guard?: { revision: string; revalidate: () => Promise<void>; signal: AbortSignal },
): Promise<unknown> {
  if (!command.enabled) throw new ConflictError('This command is disabled. Enable it first.');
  const view = await (await PluginHost.for(dataDir)).view();
  if (
    guard &&
    view.installed.find((plugin) => plugin.id === item.pluginId)?.revision !== guard.revision
  )
    throw new ConflictError('The plugin version changed.');
  const dispatch =
    item.kind === 'trigger'
      ? hotkeyDispatch(view, item)
      : commandDispatch(view, item, input, subject);
  const key = runningKey(dataDir, dispatch.pluginId);
  running.set(key, (running.get(key) ?? 0) + 1);
  try {
    return await PluginDispatcher.for(dataDir).run({
      ...dispatch,
      ...(guard ? { approval: guard, signal: guard.signal } : {}),
    });
  } finally {
    const left = (running.get(key) ?? 1) - 1;
    if (left > 0) running.set(key, left);
    else running.delete(key);
  }
}

/**
 * The run route's answer for a plugin command that does not prompt the agent (`dispatch`, C32):
 * a `runtime` one runs its function (`dispatchPluginCommand`, runtime failures as C26 maps them);
 * a `view` or `surface` one is a 409, since clients open the view (`POST
 * /v1/plugins/:id/views/:view/events`) or the surface (C36) themselves.
 */
export async function answerDispatchCommand(
  reply: FastifyReply,
  dataDir: string,
  mapped: Mapped<ServiceCommandFull>,
  request: CommandRunRequest,
): Promise<{ dispatched: true } | FastifyReply> {
  if (mapped.value.dispatch === 'view')
    throw new ConflictError('This command opens a plugin view, which Atd shows in its panel.');
  if (mapped.value.dispatch === 'surface')
    throw new ConflictError('This command opens a plugin surface, which Atd shows itself.');
  return answeringRuntimeFailures(reply, () =>
    dispatchPluginCommand(dataDir, mapped, request.input, request.subject),
  );
}
