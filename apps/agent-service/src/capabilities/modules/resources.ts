import {
  CAPABILITY_RESOURCE_MAX_BYTES,
  type CapabilityConsumer,
  type ResourceReadOutput,
} from '@atd/agent-contracts';
import { LedgerNotFound } from '../../ledger.js';
import type { ResourceScope, ResourceStore } from '../../resources.js';
import { CapabilityFailure, capabilityDenied, payloadTooLarge } from '../errors.js';
import type { ModuleHost } from '../registry.js';

/**
 * The scope a caller reads and writes resources in, from the identity its boundary established:
 * a task's own resources, or a plugin's. The renderer has no scope of its own here; it reads
 * resources through its download route.
 */
export function resourceScopeOf(consumer: CapabilityConsumer): ResourceScope {
  if (consumer.kind === 'task') return { taskId: consumer.taskId };
  if (consumer.kind === 'plugin-runtime' || consumer.kind === 'plugin-surface')
    return { pluginId: consumer.pluginId };
  throw capabilityDenied('Resources are read and written by a task or a plugin.');
}

/**
 * Whether resource `id` is in `scope`: a plugin's own resources, or what a task may read with its
 * read tool (ResourceStore.forTask: its own resources and the files its runs sent).
 */
function inScope(store: ResourceStore, scope: ResourceScope, id: string): boolean {
  if (scope.pluginId !== undefined) return store.stored(id)?.pluginId === scope.pluginId;
  return scope.taskId !== undefined && store.forTask(scope.taskId).owns(id);
}

/**
 * Resource `id` of the caller's scope with its bytes. Another scope's resource reads as one that
 * does not exist, so an id alone grants nothing.
 */
async function readOwn(
  store: ResourceStore,
  consumer: CapabilityConsumer,
  id: string,
): Promise<ResourceReadOutput> {
  const scope = resourceScopeOf(consumer);
  const notFound = () => new CapabilityFailure('not_found', `There is no resource ${id}.`);
  const row = store.stored(id);
  if (!row || !inScope(store, scope, id)) throw notFound();
  if (row.size > CAPABILITY_RESOURCE_MAX_BYTES)
    throw payloadTooLarge(
      `${row.name} is larger than the ${CAPABILITY_RESOURCE_MAX_BYTES / 1024 / 1024} MiB resources.read returns.`,
    );
  try {
    const { resource, bytes } = await store.readBytes(id);
    return { resource, bytesBase64: Buffer.from(bytes).toString('base64') };
  } catch (error) {
    // Its task went, or its file was removed outside the service.
    const missing =
      error instanceof LedgerNotFound ||
      (error instanceof Error && 'code' in error && error.code === 'ENOENT');
    if (missing) throw notFound();
    throw error;
  }
}

/**
 * The `resources` module as the service hosts it, over the resource store: each caller reads and
 * writes only its own scope's resources (`resourceScopeOf`), and what it writes is stored as that
 * scope's own copy (`ResourceRef.owner`). A plugin's resources are released when it is removed
 * (ResourceStore.releasePlugin); a task's follow its task (resources/gc.ts).
 */
export function resourcesModule(store: ResourceStore): ModuleHost<'resources'> {
  return {
    ops: {
      'resources.read': {
        run: (input, { consumer }) => readOwn(store, consumer, input.resourceId),
      },
      'resources.write': {
        run: async (input, { consumer }) =>
          store.save({
            ...resourceScopeOf(consumer),
            name: input.name,
            mime: input.mime,
            bytes: Buffer.from(input.bytesBase64, 'base64'),
          }),
      },
    },
  };
}
