import { randomUUID } from 'node:crypto';
import {
  parse,
  SpokenContinuationSchema,
  SubmitTaskRequestSchema,
  type SpokenScope,
  type TaskRun,
} from '@atd/agent-contracts';
import { scanContent } from '../memory/scanner.js';
import { skillProfilePaths } from '../skills/profile.js';
import { loadRunRole } from '../skills/roles.js';
import { heldMessageInput } from '../tasks/held-queue.js';
import type { CallReviewStore } from '../harness/call-review.js';
import type { TurnContext } from './spoken-discover.js';
import type { Execution, Sequence } from './spoken-handoff.js';

export interface AgentReturn {
  operationId: string;
  scope: SpokenScope;
  tools: TaskRun['snapshot']['tools'];
}

/** The calling run releases its per-run selections on completion. Take the actual
 * ceiling now, before the first command starts or any new staging can be consumed. */
export async function freezeAgentReturn(
  ctx: TurnContext,
  reviews: CallReviewStore,
  scope: SpokenScope,
): Promise<AgentReturn> {
  const profile = skillProfilePaths(ctx.dataDir, ctx.agentDir);
  const owner = await loadRunRole(profile, ctx.root.id);
  const call = reviews.get(ctx.root.id);
  if (
    !call ||
    !owner ||
    owner.role.roleId !== scope.roleId ||
    owner.role.revision !== scope.roleRevision
  )
    throw new Error('The original task binding is no longer available.');
  return {
    operationId: randomUUID(),
    tools: ctx.root.snapshot.tools.filter((tool) => owner.capabilities.tools.includes(tool)),
    scope: {
      ...scope,
      skills: [...owner.capabilities.skills],
      references: [...ctx.rootReferences()],
    },
  };
}

/** A terminal run on the original task. Only the completed result is new input.
 * Attachments, computer grants and the last command's own policy do not travel with it. */
export async function returnToAgent(
  { acceptance, taskId, run }: Execution,
  sequence: Sequence,
  agent: AgentReturn,
  text: string,
) {
  if (
    run.voice?.kind !== 'call' ||
    !run.voiceStep?.continueWithAgent ||
    !text.trim() ||
    text.length > 100000 ||
    scanContent(text)
  )
    throw new Error('No shareable text to continue with.');
  const { snapshot } = sequence.root;
  const { model, memory, thinkingLevel, contextWindow, computer } = snapshot;
  const voiceContinuation = parse(SpokenContinuationSchema, {
    planId: sequence.root.id,
    index: sequence.index,
    sourceRunId: run.id,
    scope: agent.scope,
  });
  await acceptance.accept(
    parse(SubmitTaskRequestSchema, {
      taskId,
      operationId: agent.operationId,
      voice: { ...run.voice, expectedRunId: run.id },
      model: { connectionId: model.connectionId, modelId: model.modelId },
      ...(thinkingLevel ? { thinkingLevel } : {}),
      ...(contextWindow ? { contextChoice: { contextWindow } } : {}),
      ...(computer
        ? {
            computer: {
              bindingIds: computer.bindingIds,
              ...(computer.browser ? { browser: computer.browser } : {}),
            },
          }
        : {}),
      tools: agent.tools,
      memory,
      fromCommand: true,
      input: heldMessageInput(text),
    }),
    { voiceContinuation, expectedVoiceModel: model },
    run.id,
  );
}
