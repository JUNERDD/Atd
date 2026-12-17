import {
  parse,
  readsSelection,
  SpokenCommandStepSchema,
  SubmitTaskRequestSchema,
  type ServiceBlock,
  type SpokenCommandStep,
  type TaskRun,
} from '@atd/agent-contracts';
import type { Ledger } from '../ledger.js';
import type { ServicePaths } from '../storage.js';
import type { RunAcceptance } from '../tasks/accept-run.js';
import { commandFingerprint } from './fingerprint.js';
import { spokenPolicy } from './spoken-scope.js';
import { launchCommand } from './launch.js';
import { currentSpokenCommand } from './spoken-catalog.js';
import type { PlannedCommand } from './spoken-plan.js';
import type { AgentReturn } from './spoken-continuation.js';

export interface Execution {
  paths: ServicePaths;
  ledger: Ledger;
  acceptance: RunAcceptance;
  taskId: string;
  run: TaskRun;
  blocks: () => readonly ServiceBlock[];
}
export interface Sequence {
  root: TaskRun;
  steps: PlannedCommand[];
  index: number;
  continuation?: AgentReturn;
}

/** Only the next step is accepted. A later one cannot race this run or wait behind itself. */
export async function handOff(
  { paths, ledger, taskId, run, acceptance }: Execution,
  sequence: Sequence,
  next: PlannedCommand,
  answer: string,
) {
  const { command, input, step, operationId, plugin } = next;
  if (step.source === 'previous') {
    if (!answer.trim() || answer.length > 100000)
      throw new Error('Choose a usable passage from the previous answer.');
    input.text = answer;
    input.selection = readsSelection(command.input) ? answer : '';
  }
  if (!run.voice) throw new Error('Missing spoken turn.');
  const voice = { ...run.voice, expectedRunId: run.id };
  const { snapshot } = sequence.root;
  const model = {
    connectionId: snapshot.model.connectionId,
    modelId: snapshot.model.modelId,
  };
  const voiceStep = parse(SpokenCommandStepSchema, {
    scope: next.scope,
    commandId: command.id,
    name: command.name,
    revision: command.revision,
    planId: sequence.root.id,
    index: sequence.index,
    source: step.source,
    ...(step.continueWithAgent ? { continueWithAgent: true } : {}),
    sourceRunId: step.runId ?? (step.source === 'previous' ? run.id : sequence.root.id),
    ...(step.callId ? { sourceCallId: step.callId } : {}),
    ...(plugin ? { plugin } : {}),
    output: command.output,
    ...(!command.dispatch && step.delivery ? { delivery: step.delivery } : {}),
  });
  if (plugin) await currentSpokenCommand(paths.root, voiceStep);
  if (command.dispatch) {
    if (!plugin || plugin.dispatch !== command.dispatch)
      throw new Error('The command has no plugin target.');
    // Use the task acceptance transaction, but keep the exact input (no template expansion)
    // and grant no model tools. The plugin's own runtime is still governed by its broker.
    return acceptance.accept(
      parse(SubmitTaskRequestSchema, {
        taskId,
        operationId,
        input,
        voice,
        model,
        tools: [],
        memory: false,
        fromCommand: true,
      }),
      { voiceStep, expectedVoiceModel: next.model },
      run.id,
    );
  }
  return launchCommand(
    {
      paths,
      ledger,
      manager: {
        submit: (request, internal) =>
          acceptance.accept(
            { ...request, voice },
            { ...internal, voiceStep, expectedVoiceModel: next.model },
            run.id,
          ),
      },
    },
    {
      taskId,
      operationId,
      commandId: command.id,
      expectedRevision: command.revision,
      expectedFingerprint: commandFingerprint(command),
      input,
      output: { action: 'panel', review: command.output.review },
      policy: spokenPolicy(sequence.root, command),
    },
    { voiceStep },
  );
}

/** Failing to start the *next* command must not turn the preceding completed result into a failure. */
export async function haltAfter(
  { ledger, taskId, run }: Execution,
  reason: NonNullable<SpokenCommandStep['halt']>,
) {
  if (!run.voiceStep) throw new Error('The command plan could not start. Review the request.');
  await ledger.change((data) => {
    const current = data.tasks.find((t) => t.id === taskId)?.runs.at(-1);
    if (current?.id === run.id && current.status === 'running' && current.voiceStep)
      current.voiceStep.halt = reason;
  });
}
