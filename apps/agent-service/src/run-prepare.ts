import type { TaskRun } from '@atd/agent-contracts';
import {
  CALL_DIRECT_INSTRUCTIONS,
  CALL_INSTRUCTIONS,
  CONTINUE_INSTRUCTIONS,
  STEP_INSTRUCTIONS,
  voiceCallToolMode,
} from './commands/spoken-tool.js';
import { isRestrictedComputerRun } from './computer/tool-set.js';
import type { RunFolders } from './folders/material.js';
import { createLiteState } from './lite-session.js';
import type { LiveState } from './live-state.js';
import { freezeLiteRunMemory } from './memory/run-memory.js';
import {
  applyRunToSession,
  createLiveState,
  NO_RUN_MATERIAL,
  type RunAttachment,
  type RunMaterial,
  type SessionFactoryDeps,
} from './pi-session.js';
import { prepareRunBinding } from './run-binding.js';
import { freezeMemory, freezeRunSelections } from './run-freeze.js';
import { timePreparation } from './run-preparation-timing.js';
import type { LiveSlot } from './session-release.js';
import { runSkillsError } from './skills/run-skills.js';
import type { RuntimeAgent } from './subagents/agents.js';
import { CONTEXT_BUDGET, runInputSize } from './tasks/run-budget.js';
import { freezeViewInitiative } from './views/initiative.js';

/**
 * What a run executes with before it prompts (task-runner.ts): its material and the session it
 * prompts on. A full run freezes its skill, role, MCP, agent, memory and reference selections
 * (run-freeze.ts) and binds its session from them (run-binding.ts); a lite run (`RunSnapshot.lite`)
 * freezes only its core memory and takes the lite session (lite-session.ts).
 */

/** A run ready for its session, or why it fails before one opens. */
export type PreparedRun =
  | { blocked: string }
  | { blocked: null; material: RunMaterial; agents: RuntimeAgent[] };

function runInstructions(run: TaskRun, canPlanCommands: boolean): string {
  if (run.voice?.kind !== 'call') return run.snapshot.instructions;
  const callPrompt = run.voiceStep
    ? STEP_INSTRUCTIONS
    : run.voiceContinuation
      ? CONTINUE_INSTRUCTIONS
      : canPlanCommands
        ? CALL_INSTRUCTIONS
        : CALL_DIRECT_INSTRUCTIONS;
  return [run.snapshot.instructions, callPrompt].filter(Boolean).join('\n');
}

/**
 * Freezes the run's selections and view level and reads its folders into its material. A run whose
 * selected skills cannot load is `blocked`; a folder or the settings file that cannot be read
 * throws, which fails the run.
 */
export async function prepareRun(
  deps: SessionFactoryDeps,
  run: TaskRun,
  attachments: RunAttachment[],
  folders: RunFolders,
): Promise<PreparedRun> {
  if (run.snapshot.lite) {
    deps.audit({ taskId: deps.taskId, runId: run.id, lite: true });
    // A lite run shows only its core memory, within what its input leaves of the context budget.
    const room = CONTEXT_BUDGET - runInputSize(run.snapshot);
    const memory = await freezeMemory(deps, run, (store) =>
      freezeLiteRunMemory(store, run.snapshot.memory, room),
    );
    const material = {
      ...NO_RUN_MATERIAL,
      instructions: runInstructions(run, false),
      attachments,
      folders: await folders(),
      memory,
    };
    return { blocked: null, material, agents: [] };
  }
  // T3/T4: skill, role, MCP and reference selections freeze once at
  // accept; the run's material and session binding come from them.
  const frozen = await timePreparation('freeze_selections', () => freezeRunSelections(deps, run));
  const blocked = runSkillsError(run, frozen.skills.loaded, frozen.catalog);
  if (blocked) return { blocked };
  const canPlanCommands =
    voiceCallToolMode(run, frozen.toolCeiling, isRestrictedComputerRun(run.snapshot)) ===
    'commands';
  const material: RunMaterial = {
    instructions: runInstructions(run, canPlanCommands),
    attachments,
    folders: await timePreparation('folders', folders),
    references: frozen.references.material,
    stagedReferences: frozen.references.staged,
    skills: frozen.skills.loaded,
    catalog: frozen.catalog,
    memory: frozen.memory,
    computer: frozen.computer,
    // As the run starts, so a change in Settings applies from the next run; a lite run keeps null.
    viewInitiative: await timePreparation('view_initiative', () =>
      freezeViewInitiative(deps.ctx.paths),
    ),
    pluginInstructions: frozen.pluginInstructions,
    pluginRecommendations: frozen.pluginRecommendations,
    pluginRules: frozen.pluginRules,
    pluginAgent: frozen.pluginAgent,
  };
  return { blocked: null, material, agents: frozen.agents };
}

/** What opening a run's session needs from its runner. */
export interface RunSessionDeps {
  session: SessionFactoryDeps;
  slot: LiveSlot;
  /** Whether Stop was requested for the run. */
  stopped: () => boolean;
}

/**
 * The session the run prompts on, once the runner holds the run's material: the live one when it
 * serves the run's binding and model (`applyRunToSession`), else a new one on the same session
 * file. A lite session serves no other run, and a lite run never reuses a session.
 */
export async function openRunSession(
  deps: RunSessionDeps,
  run: TaskRun,
  agents: RuntimeAgent[],
): Promise<LiveState> {
  const binding = run.snapshot.lite
    ? null
    : await timePreparation('session_binding', () => prepareRunBinding(deps.session, run, agents));
  // An idle or tier-change release still shutting the session down ends before it reopens. A
  // run stopped while it waited ends here, leaving the session untouched.
  await timePreparation('session_settled', () => deps.slot.settled());
  if (deps.stopped()) throw new Error('The run stopped before its session opened.');
  const live = deps.slot.live;
  if (
    live &&
    binding &&
    (await timePreparation('session_reuse', () => applyRunToSession(live, run, binding)))
  )
    return live;
  // A changed run binding or another connection needs a new session;
  // reopen it from the same session file.
  await timePreparation('session_close', () => deps.slot.close('new'));
  const opened = await timePreparation('session_create', () =>
    binding ? createLiveState(deps.session, run, binding) : createLiteState(deps.session, run),
  );
  return deps.slot.hold(opened);
}
