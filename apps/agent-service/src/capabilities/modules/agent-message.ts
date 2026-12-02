import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { SurfaceType } from '@atd/plugin-kit';
import { CapabilityFailure, capabilityDenied, capabilityUnavailable } from '../errors.js';
import type { ModuleHost } from '../registry.js';
import { submitPrompt, type AgentRunDeps } from './agent.js';

/**
 * What a plugin surface's host tells the service about one call, beside the identity the route
 * takes from its path: the surface's type, as the route found it in the catalog, and the task the
 * host shows the surface for (a tool renderer's transcript, the panel's task under an overlay).
 * The surface itself never names either (C36).
 */
export interface SurfaceHostContext {
  type: SurfaceType;
  taskId?: string;
}

/**
 * The host context of the surface call running now. The broker passes a handler only the caller's
 * identity (`consumerOf`), so the invoke route (plugins/surfaces/invoke.ts) runs the call inside
 * this store and `agent.message` reads it here; nothing else sets it.
 */
const hostContexts = new AsyncLocalStorage<SurfaceHostContext>();

/** Runs `call`, a plugin surface's capability call, with the context its host supplied. */
export function withSurfaceHostContext<T>(
  context: SurfaceHostContext,
  call: () => Promise<T>,
): Promise<T> {
  return hostContexts.run(context, call);
}

/**
 * `agent.message` (C36): the user's words from a plugin surface, sent on a gesture the renderer
 * checked. With a task from the host, they continue it; without one, a new task the user sees,
 * with the plugin as its origin (the `agent.tasks.create` path). A `settings` surface cannot
 * message, whatever its host says. Only plugin surfaces are consumers (the registry refuses
 * anyone else before the handler runs).
 */
export function agentMessage(
  deps: AgentRunDeps,
): NonNullable<ModuleHost<'agent'>['ops']['agent.message']> {
  return {
    run: ({ text }, { consumer, signal }) => {
      signal.throwIfAborted();
      if (consumer.kind !== 'plugin-surface')
        throw capabilityDenied('Only plugin surfaces send messages to the agent.');
      const context = hostContexts.getStore();
      if (!context) throw capabilityUnavailable("agent.message needs the surface's host.");
      if (context.type === 'settings')
        throw capabilityDenied('A settings surface cannot send messages to the agent.');
      const input = { prompt: text };
      if (context.taskId === undefined)
        return submitPrompt(deps, {
          taskId: randomUUID(),
          origin: { kind: 'plugin', pluginId: consumer.pluginId },
          input,
        });
      const { taskId } = context;
      if (!deps.ledger.data.tasks.some((task) => task.id === taskId))
        throw new CapabilityFailure('not_found', `There is no task ${taskId}.`);
      return submitPrompt(deps, { taskId, input });
    },
  };
}
