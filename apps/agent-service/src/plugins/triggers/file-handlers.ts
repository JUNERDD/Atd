import {
  CAPABILITY_RESOURCE_MAX_BYTES,
  type PluginFileHandler,
  type ResourceRef,
} from '@atd/agent-contracts';
import type { PluginDiagnostic } from '@atd/plugin-kit';
import { ConflictError } from '../../errors.js';
import { LedgerNotFound } from '../../ledger.js';
import type { ResourceStore } from '../../resources.js';
import { isShared } from '../../resources/stored.js';
import type { PluginView } from '../host.js';
import { componentsOfKind, type KindComponent } from '../kind-components.js';
import type { PluginDispatcher } from './dispatcher.js';
import { acceptsMediaType, mediaTypesOf } from './file-types.js';

/** `PluginFileHandlerSchema.mimeTypes` holds at most this many. */
const MAX_HANDLER_TYPES = 64;

type FileTrigger = KindComponent<'trigger'> & {
  component: { on: { kind: 'fileOpen'; types: string[] } };
};

function fileTriggers(view: PluginView): FileTrigger[] {
  return componentsOfKind(view, 'trigger').filter(
    (entry): entry is FileTrigger => entry.component.on.kind === 'fileOpen',
  );
}

function pluginName(view: PluginView, pluginId: string): string {
  const plugin = view.catalog.plugins.find((entry) => entry.id === pluginId);
  return (plugin?.displayName || plugin?.name || pluginId).slice(0, 256);
}

/**
 * The effective `fileOpen` triggers (C26: plugin on, reviewed, item on) as the composer offers
 * them, each with its declared types mapped to media types. A trigger none of whose types map is
 * not offered; `fileTriggerDiagnostics` reports the unmapped ones on the plugin's page.
 */
export function listFileHandlers(view: PluginView): PluginFileHandler[] {
  return fileTriggers(view).flatMap(({ item, component }) => {
    if (!item.enabled) return [];
    const { mimeTypes } = mediaTypesOf(component.on.types);
    if (!mimeTypes.length) return [];
    return [
      {
        pluginId: item.pluginId,
        pluginName: pluginName(view, item.pluginId),
        trigger: component.name,
        mimeTypes: mimeTypes.slice(0, MAX_HANDLER_TYPES),
      },
    ];
  });
}

/** A warning for each `fileOpen` trigger of `pluginId` that declares a type Atd cannot map. */
export function fileTriggerDiagnostics(view: PluginView, pluginId: string): PluginDiagnostic[] {
  return fileTriggers(view).flatMap(({ item, component }) => {
    if (item.pluginId !== pluginId) return [];
    const { unmapped } = mediaTypesOf(component.on.types);
    if (!unmapped.length) return [];
    return [
      {
        level: 'warning',
        code: 'invalid-component',
        message: `Trigger "${component.name}" is not offered for ${unmapped.join(', ')}: Atd does not know which files these types name.`,
        component: { kind: 'trigger', name: component.name },
      },
    ];
  });
}

export interface FileHandoffDeps {
  resources: ResourceStore;
  dispatcher: PluginDispatcher;
}

/**
 * Hands shared attachments to a plugin's `fileOpen` trigger (C26), after the user picked
 * "Send to <plugin>" on them. Every resource is checked before anything happens: it must be a
 * shared attachment of the user's (409 otherwise: a task's or a plugin's own resource is never
 * handed over), of a type the trigger declares, and small enough for the plugin to read (400).
 * Then each is copied into the plugin's own scope, which is all the plugin can read
 * (`resources.read` resolves by owner), so it reads exactly these files and nothing else; the
 * copies are released with the plugin's other resources when it is removed. The trigger function
 * gets the copies' references (`{on: 'fileOpen', files}`); the dispatch is audited.
 */
export async function handOffFiles(
  deps: FileHandoffDeps,
  view: PluginView,
  request: { pluginId: string; trigger: string; resourceIds: readonly string[] },
): Promise<{ ok: true }> {
  const found = fileTriggers(view).find(
    ({ item, component }) =>
      item.pluginId === request.pluginId && component.name === request.trigger,
  );
  if (!found) throw new LedgerNotFound('Plugin file trigger', request.trigger);
  const { item, component } = found;
  const dispatch = {
    pluginId: request.pluginId,
    item: `trigger:${component.name}`,
    source: 'fileOpen' as const,
    target: { kind: 'trigger' as const, name: component.fn },
  };
  const refuse = (error: Error): never => {
    deps.dispatcher.refused(dispatch, error.message);
    throw error;
  };
  if (!item.enabled) refuse(new ConflictError('This plugin trigger is turned off.'));
  const { mimeTypes } = mediaTypesOf(component.on.types);
  const rows = request.resourceIds.map((id) => {
    const row = deps.resources.stored(id);
    if (!row) return refuse(new LedgerNotFound('Resource', id));
    if (!isShared(row))
      return refuse(
        new ConflictError(`${row.name} is not a file you attached, so it cannot be sent.`),
      );
    if (!acceptsMediaType(mimeTypes, row.mime))
      return refuse(new TypeError(`Invalid request: ${row.name} is not a file this plugin takes.`));
    if (row.size > CAPABILITY_RESOURCE_MAX_BYTES)
      return refuse(
        new TypeError(
          `Invalid request: ${row.name} is larger than the ${CAPABILITY_RESOURCE_MAX_BYTES / 1024 / 1024} MiB a plugin can read.`,
        ),
      );
    return row;
  });
  const files: ResourceRef[] = [];
  for (const row of rows)
    files.push(
      await deps.resources.save({
        pluginId: request.pluginId,
        name: row.name,
        mime: row.mime,
        read: async () => (await deps.resources.readBytes(row.id)).bytes,
      }),
    );
  await deps.dispatcher.run({ ...dispatch, input: { on: 'fileOpen', files } });
  return { ok: true };
}
