import {
  isStandaloneSurfaceType,
  snapshotToolsFor,
  type ServiceCommandFull,
  type SpokenCommandStep,
  type SpokenPlugin,
} from '@atd/agent-contracts';
import type { PluginRunSnapshot } from '@atd/plugin-kit';
import { currentPluginComponents, inSnapshot, type Mapped } from '../plugins/components.js';
import type { PluginView } from '../plugins/host.js';
import { componentsOfKind } from '../plugins/kind-components.js';
import { commandFingerprint } from './fingerprint.js';
import { spokenScope } from './spoken-scope.js';
import { CommandStore } from './store.js';
import { templateReferences } from './templates.js';

interface Candidate {
  command: ServiceCommandFull;
  plugin?: SpokenPlugin;
  noText?: boolean;
}

function usesText(command: ServiceCommandFull) {
  return templateReferences(command.instructions).some(
    (t) => t.name === 'input' || t.name === 'selection',
  );
}

/** Resolve both the command and what it opens against one effective installation. */
function target(view: PluginView, mapped: Mapped<ServiceCommandFull>) {
  const { item, value } = mapped;
  const { pluginId, localName } = item;
  if (item.kind === 'trigger') {
    const trigger = componentsOfKind(view, 'trigger').find(
      (t) => t.plugin.id === pluginId && t.component.name === localName && t.item.enabled,
    );
    if (trigger?.component.on.kind === 'hotkey')
      return { destination: trigger.component.fn, noText: true };
    return;
  }
  if (value.dispatch === 'view' || value.dispatch === 'surface') {
    const destination = value[value.dispatch];
    if (!destination) return;
    const found = componentsOfKind(view, value.dispatch).find(
      (t) => t.plugin.id === pluginId && t.component.name === destination && t.item.enabled,
    );
    if (!found) return;
    if (found.component.kind === 'view' || found.component.type === 'overlay')
      return { destination, noText: false };
    if (isStandaloneSurfaceType(found.component.type)) return { destination, noText: true };
    return;
  }
  if (!value.dispatch) return { destination: localName, noText: !usesText(value) };
  const handler = componentsOfKind(view, 'command').find(
    (t) => t.plugin.id === pluginId && t.component.name === localName && t.item.enabled,
  )?.component.handler;
  if (handler?.kind === 'runtime') return { destination: handler.fn, noText: false };
}

function installedCandidate(
  view: PluginView,
  mapped: Mapped<ServiceCommandFull>,
): Candidate | undefined {
  const command = mapped.value;
  const { pluginId } = mapped.item;
  if (!command.enabled || !mapped.item.enabled || pluginId !== command.pluginId) return;
  const revision = view.installed.find((p) => p.id === pluginId)?.revision;
  const resolved = target(view, mapped);
  if (!revision || !resolved) return;
  return {
    command,
    noText: resolved.noText,
    plugin: {
      pluginId,
      revision,
      fingerprint: commandFingerprint(command),
      dispatch: command.dispatch ?? 'prompt',
      destination: resolved.destination,
    },
  };
}

export async function spokenCatalog(ctx: Parameters<typeof spokenScope>[0]) {
  const { dataDir } = ctx;
  const { tools, input } = ctx.root.snapshot;
  const [store, { view, components }, resolve] = await Promise.all([
    CommandStore.load(dataDir),
    currentPluginComponents(dataDir, ['command']),
    spokenScope(ctx),
  ]);
  const personal = store.list();
  const personalIds = new Set(personal.map((c) => c.id));
  const all: Candidate[] = personal.map((command) => ({ command, noText: !usesText(command) }));
  for (const mapped of components.commands) {
    if (personalIds.has(mapped.value.id)) continue;
    const candidate = installedCandidate(view, mapped);
    if (candidate) all.push(candidate);
  }
  return all.flatMap((candidate) => {
    const { command } = candidate;
    if (
      !command.enabled ||
      command.input.source === 'clipboard' ||
      (!command.dispatch &&
        templateReferences(command.instructions).some((t) => t.name === 'clipboard')) ||
      (command.input.source === 'screenshot' &&
        !input.files.some((file) => file.type.startsWith('image/'))) ||
      !snapshotToolsFor(command.tools).every((t) => tools.includes(t))
    )
      return [];
    const allowed = resolve(command);
    return allowed ? [{ ...candidate, ...allowed }] : [];
  });
}

function matchingCommand(
  view: PluginView,
  commands: readonly Mapped<ServiceCommandFull>[],
  commandId: string,
  expected: SpokenPlugin,
) {
  const mapped = commands.find((c) => c.value.id === commandId);
  const current = mapped && installedCandidate(view, mapped)?.plugin;
  if (
    !mapped ||
    !current ||
    current.pluginId !== expected.pluginId ||
    current.revision !== expected.revision ||
    current.fingerprint !== expected.fingerprint ||
    current.dispatch !== expected.dispatch ||
    current.destination !== expected.destination
  )
    throw new Error('The plugin command changed or is unavailable. No further steps were started.');
  return mapped;
}

/** The frozen selection must include both the command and anything it is about to display.
 * A live installation on its own cannot restore something omitted from this run. */
export function assertFrozenSpokenPlugin(
  snapshot: PluginRunSnapshot,
  view: PluginView,
  commands: readonly Mapped<ServiceCommandFull>[],
  step: SpokenCommandStep,
) {
  const expected = step.plugin;
  if (!expected) return;
  const { pluginId, revision, dispatch, destination } = expected;
  const mapped = matchingCommand(view, commands, step.commandId, expected);
  if (
    !snapshot.plugins.some((p) => p.id === pluginId && p.revision === revision) ||
    !inSnapshot(snapshot, mapped.item) ||
    mapped.value.revision !== step.revision ||
    ((dispatch === 'surface' || dispatch === 'view') &&
      !view.catalog.items.some(
        (item) =>
          item.pluginId === pluginId &&
          item.kind === dispatch &&
          item.localName === destination &&
          item.enabled &&
          inSnapshot(snapshot, item),
      ))
  )
    throw new Error('The plugin command or its destination is unavailable to this run.');
}

/** A single read of the installation covers the destination and the commands whose
 * results it consumes. Either side may have been revoked during approval. */
export async function currentSpokenCommand(
  dataDir: string,
  step: SpokenCommandStep,
  sources: readonly SpokenCommandStep[] = [],
) {
  const [store, installation] = await Promise.all([
    CommandStore.load(dataDir),
    step.plugin || sources.some((s) => s.plugin)
      ? currentPluginComponents(dataDir, ['command'])
      : undefined,
  ]);
  const personal = new Map(store.list().map((c) => [c.id, c]));
  function resolve({ commandId, revision, plugin }: SpokenCommandStep) {
    const command = personal.get(commandId);
    if (!plugin) {
      if (!command?.enabled || command.revision !== revision)
        throw new Error('The saved command changed or is no longer available.');
      return;
    }
    if (command || !installation)
      throw new Error('The command now resolves to a different source.');
    const { view, components } = installation;
    const mapped = matchingCommand(view, components.commands, commandId, plugin);
    if (mapped.value.revision !== revision) throw new Error('The plugin command revision changed.');
    return mapped;
  }
  for (const source of sources) resolve(source);
  return resolve(step);
}
