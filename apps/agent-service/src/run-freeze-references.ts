import { errorMessage, type RunReference, type TaskRun } from '@atd/agent-contracts';
import { recommendedPlugins } from './plugins/recommendations.js';
import { CONTEXT_BUDGET, taskInputSize } from './tasks/run-budget.js';
import {
  resolveRunReferences,
  type ReferenceContext,
  type RunReferences,
} from './references/material.js';
import { takeTaskReferences } from './references/staging.js';
import type { RunFreezeDeps } from './run-freeze.js';

export type FrozenReferenceInputs = Pick<
  ReferenceContext,
  | 'toolCeiling'
  | 'mcp'
  | 'skillChars'
  | 'memoryChars'
  | 'agents'
  | 'plugins'
  | 'pluginTools'
  | 'skillCatalog'
>;

export interface FrozenReferences extends RunReferences {
  readonly staged: readonly RunReference[];
}

/**
 * Resolves the references staged for this run against the tool ceiling, MCP state, skills,
 * plugins and catalog subagents frozen just before (references/material.ts). They reach the run
 * only through its material, so nothing is written per run and nothing needs a release.
 */
export async function freezeReferencesForRun(
  deps: RunFreezeDeps,
  run: TaskRun,
  frozen: FrozenReferenceInputs,
): Promise<{ references: FrozenReferences; pluginRecommendations: string }> {
  const bound = run.voiceStep ?? run.voiceContinuation;
  const references =
    bound?.scope.references ?? (await takeTaskReferences(deps.ctx.paths.root, deps.taskId));
  const resolved = await resolveRunReferences(
    {
      ledger: deps.ctx.ledger,
      dataDir: deps.ctx.paths.root,
      agentDir: deps.ctx.paths.agentDir,
      log: deps.ctx.log,
      taskId: deps.taskId,
      run,
      ...frozen,
    },
    references,
  );
  for (const entry of resolved.audit) deps.audit({ taskId: deps.taskId, runId: run.id, ...entry });
  // References include the quoted passages already counted by taskInputSize.
  const { input, instructions } = run.snapshot;
  const room =
    CONTEXT_BUDGET -
    taskInputSize({ ...input, chips: [] }) -
    instructions.length -
    frozen.skillChars -
    frozen.memoryChars -
    resolved.material.length;
  let pluginRecommendations = '';
  if (frozen.plugins) {
    try {
      pluginRecommendations = await recommendedPlugins(
        deps.ctx.paths.root,
        run.snapshot,
        references,
        frozen.plugins.view,
        room,
      );
    } catch (error) {
      deps.ctx.log.warn('Plugin recommendations unavailable for this run.', {
        error: errorMessage(error),
      });
    }
  }
  return { references: { ...resolved, staged: references }, pluginRecommendations };
}
