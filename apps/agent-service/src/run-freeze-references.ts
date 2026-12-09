import type { TaskRun } from '@atd/agent-contracts';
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

/**
 * Resolves the references staged for this run against the tool ceiling, MCP state, skills,
 * plugins and catalog subagents frozen just before (references/material.ts). They reach the run
 * only through its material, so nothing is written per run and nothing needs a release.
 */
export async function freezeReferencesForRun(
  deps: RunFreezeDeps,
  run: TaskRun,
  frozen: FrozenReferenceInputs,
): Promise<RunReferences> {
  const references = await takeTaskReferences(deps.ctx.paths.root, deps.taskId);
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
  return resolved;
}
