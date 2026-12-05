import type { ServiceBlock, TaskRun } from '@atd/agent-contracts';
import type { LiveState } from '../../live-state.js';
import type { SessionFactoryDeps } from '../../pi-session.js';
import { effectiveTaskTier } from '../../tasks/tier.js';
import { observeHook } from './dispatch.js';
import { hooksFor } from './frozen-set.js';
import { modelName, runKindOf } from './session.js';

/**
 * `run.end` (design §5): an observe hook the parent run fires once it settled, however it ended,
 * with its status, how long it executed and the tokens its model messages used. The runner calls
 * it from its `finally` (task-runner.ts), so it runs outside any session dispatcher: a plugin whose
 * hooks a session paused still gets it. A lite run froze no hooks and fires none.
 */

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** The run's token usage: every model message of the run once (its blocks share one copy). */
function runUsage(blocks: readonly ServiceBlock[], runId: string): Usage {
  const total: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const counted = new Set<number>();
  for (const block of blocks) {
    if (block.runId !== runId || !('usage' in block) || !block.usage) continue;
    if (counted.has(block.timestamp)) continue;
    counted.add(block.timestamp);
    total.input += block.usage.input;
    total.output += block.usage.output;
    total.cacheRead += block.usage.cacheRead;
    total.cacheWrite += block.usage.cacheWrite;
  }
  return total;
}

/** Fires the run's `run.end` hooks without waiting for them. `startedAt` is when it began executing. */
export function fireRunEnd(
  deps: SessionFactoryDeps,
  run: TaskRun,
  live: LiveState | null,
  startedAt: number,
): void {
  const { pluginAgent } = deps.currentMaterial();
  const hooks = hooksFor(pluginAgent.hooks, 'run.end', 'parent');
  if (!hooks.length) return;
  const { ctx, taskId } = deps;
  const payload = {
    run: {
      taskId,
      runId: run.id,
      kind: runKindOf(run.snapshot),
      model: modelName(live?.session.model),
      tier: effectiveTaskTier(ctx.ledger, taskId, ctx.tier),
      language: pluginAgent.language,
    },
    status: ctx.ledger.run(taskId, run.id).status,
    durationMs: Math.max(0, Date.now() - startedAt),
    usage: runUsage(live?.transcript.snapshot().blocks ?? [], run.id),
  };
  const host = { taskId, runtimes: ctx.runtimes, log: ctx.log };
  for (const hook of hooks) void observeHook(host, hook, payload);
}
