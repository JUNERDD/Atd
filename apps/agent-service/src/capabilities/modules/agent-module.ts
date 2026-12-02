import { randomUUID } from 'node:crypto';
import { isLegacyAppId, type CapabilityConsumer, type TaskOrigin } from '@atd/agent-contracts';
import { CapabilityFailure, capabilityDenied } from '../errors.js';
import type { ModuleHost } from '../registry.js';
import { agentRun, submitPrompt, type AgentRunDeps } from './agent.js';
import { agentMessage } from './agent-message.js';

/**
 * The task origin of a plugin caller: every task a plugin starts names it, which marks its first
 * run as background inference and shows the plugin in history and task activity. The module's
 * consumers are plugins only (the registry refuses anyone else before a handler runs).
 */
function pluginOrigin(consumer: CapabilityConsumer): Extract<TaskOrigin, { kind: 'plugin' }> {
  if (consumer.kind === 'plugin-runtime' || consumer.kind === 'plugin-surface')
    return { kind: 'plugin', pluginId: consumer.pluginId };
  throw capabilityDenied('Only plugins start tasks through the agent module.');
}

/**
 * The origin of an `agent.run` task: a user app that became a plugin (an app id, which only an
 * agent source may publish under) keeps the app origin its tasks had, so history and task
 * activity still show the app (C9).
 */
function runOrigin(consumer: CapabilityConsumer): TaskOrigin {
  const origin = pluginOrigin(consumer);
  return isLegacyAppId(origin.pluginId) ? { kind: 'app', appId: origin.pluginId } : origin;
}

/**
 * The `agent` module as the service hosts it for plugins (plan T3.7), registered once the run
 * manager exists. Apps that did not migrate keep their own path (apps/capabilities/broker.ts);
 * both give an app's tasks the app origin.
 * - `agent.run`: a background task run to its end, streaming its progress (`agentRun`).
 * - `agent.tasks.create`: a task the user sees and continues in the panel; answers once the run
 *   is accepted, without waiting for it.
 * - `agent.tasks.continue`: a follow-up run of a task the same plugin created; another plugin's
 *   or the user's task reads as one that does not exist.
 * - `agent.message`: the user's words from a plugin surface, to the task its host names
 *   (agent-message.ts).
 * Each run passes the task's gate at its tier like any other, and its confirms show in the panel.
 */
export function agentModule(deps: AgentRunDeps): ModuleHost<'agent'> {
  return {
    ops: {
      'agent.run': {
        run: (input, { consumer, signal, emit }) =>
          agentRun(deps, runOrigin(consumer), input, signal, emit),
      },
      'agent.tasks.create': {
        run: (input, { consumer, signal }) => {
          signal.throwIfAborted();
          return submitPrompt(deps, {
            taskId: randomUUID(),
            origin: pluginOrigin(consumer),
            input,
          });
        },
      },
      'agent.tasks.continue': {
        run: ({ taskId, prompt }, { consumer, signal }) => {
          signal.throwIfAborted();
          const { pluginId } = pluginOrigin(consumer);
          const task = deps.ledger.data.tasks.find((item) => item.id === taskId);
          if (task?.origin?.kind !== 'plugin' || task.origin.pluginId !== pluginId)
            throw new CapabilityFailure('not_found', `There is no task ${taskId} of this plugin.`);
          return submitPrompt(deps, { taskId, input: { prompt } });
        },
      },
      'agent.message': agentMessage(deps),
    },
  };
}
