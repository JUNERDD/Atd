import { Compile } from 'typebox/compile';
import { PluginHookResultSchemas, type PluginHookResult } from '@atd/agent-contracts';
import type { LiveState } from '../../live-state.js';
import { effectiveTaskTier } from '../../tasks/tier.js';
import { hooksFor } from './frozen-set.js';
import { hookRun } from './session.js';
import { parentSessionHooks, type SessionDeps } from './session-plugins.js';

/**
 * `compact.before` (design §5) on a manual compaction: each hook may add instructions for the
 * summary, which follow the person's own in dispatch order. Pi's `session_before_compact` cannot
 * add instructions, so only the compaction the person starts runs it; an automatic compaction
 * runs none. The hooks are the ones the task's last run kept (task-runner.ts), so a task the
 * service has not run since it started has none. A hook that fails adds nothing.
 */

const CompactBefore = Compile(PluginHookResultSchemas['compact.before']);
const isCompactBefore = (value: unknown): value is PluginHookResult<'compact.before'> =>
  CompactBefore.Check(value);

/** The compaction's instructions: the person's, then each hook's. */
export async function compactInstructions(
  deps: SessionDeps,
  live: LiveState,
  instructions: string | undefined,
): Promise<string | undefined> {
  const plugins = deps.currentMaterial().pluginAgent;
  const subscribed = hooksFor(plugins.hooks, 'compact.before', 'parent');
  if (!subscribed.length) return instructions;
  const tier = effectiveTaskTier(deps.ctx.ledger, deps.taskId, deps.ctx.tier);
  const session = parentSessionHooks(deps, plugins, { manager: live.manager, tier });
  const payload = {
    run: hookRun(session, live.session.model),
    messages: live.session.messages.length,
    tokens: live.context.current().tokens,
  };
  const added: string[] = [];
  for (const hook of subscribed) {
    const answer = await session.dispatcher.policy(hook, payload, isCompactBefore);
    if (answer.kind === 'answer' && answer.value?.instructions)
      added.push(answer.value.instructions);
  }
  const all = [instructions, ...added].filter((text) => text?.trim());
  return all.length ? all.join('\n\n') : undefined;
}
