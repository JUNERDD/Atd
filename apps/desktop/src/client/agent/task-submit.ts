import { runCommand, type AgentClientOptions } from '@atd/agent-client';
import {
  snapshotToolsFor,
  type QueueGuard,
  type ScreenshotTextFollowUp,
} from '@atd/agent-contracts';
import type { AgentRequest, SubmitRequest, TaskDetail } from './bridge';
import type { CommandDefinition } from './command-schema';
import { stageRunChoices } from './run-staging';
import { notConnected } from './service-manage';
import type { TaskClient } from './service-tasks';
import { isActive, type AgentTask } from './task-schema';

/** What submitting needs beyond the task cache: the connection and the command list. */
export interface SubmitContext {
  options: () => AgentClientOptions | null;
  findCommand: (id: string) => CommandDefinition;
}

/**
 * Verifies spoken-turn submit/queue preconditions against cached task state and returns the
 * queue guard when queuing a spoken follow-up or steer onto an active run.
 */
function validateVoiceSubmit(
  request: SubmitRequest,
  previous: AgentTask | null,
  busy: boolean,
): QueueGuard | undefined {
  const { voice, voiceQueue } = request;
  const latest = previous?.runs.at(-1) ?? null;
  if (voice && (latest?.id ?? null) !== voice.expectedRunId)
    throw new Error('The conversation changed. Review the transcript before sending.');
  if (!busy || !voice) {
    if (voiceQueue) throw new Error('The active run changed.');
    return undefined;
  }
  if (!voiceQueue || request.input.chips?.length || latest?.snapshot.lite)
    throw new Error('Review the spoken message before queuing.');
  if (!voice.expectedRunId) throw new Error('The active run changed.');
  return { operationId: request.invocationId, expectedRunId: voice.expectedRunId };
}

/**
 * Starts a run, or queues a follow-up on the task's active run, and resolves with the task's
 * detail. `holder` is the view that submitted; it now shows the task, so its transcript stays
 * loaded (see `TaskClient.changedDetail`). A saved command runs through the service's command
 * launch.
 */
export async function submitTask<S>(
  tasks: TaskClient<S>,
  context: SubmitContext,
  request: Extract<AgentRequest, { action: 'submit' }>,
  holder?: S,
): Promise<TaskDetail> {
  const http = tasks.http();
  if (request.savedRun)
    throw new Error('Saved runs are unavailable until the service delivers commands (owner T2).');
  if (request.commandId)
    return runSavedCommand(tasks, context, request, context.findCommand(request.commandId), holder);
  const previous = request.taskId ? (tasks.entries.get(request.taskId)?.task ?? null) : null;
  const { voice, voiceQueue } = request;
  const busy = previous?.runs.some((run) => isActive(run.status)) ?? false;
  const voiceGuard = validateVoiceSubmit(request, previous, busy);
  // A replacement prompt branches the session, which only an idle task can do; queuing it as a
  // follow-up would append instead of replacing. (The service refuses one without `taskId`.)
  if (request.branchBefore && busy)
    throw new Error('Wait for the current run to finish before changing an earlier message.');
  const screenshotText = screenshotFollowUp(request);
  if (busy && previous) {
    // A queued follow-up is text only; the answer format it would be told would not reach it.
    if (screenshotText)
      throw new Error('Wait for the current run to finish before making a new version.');
    if (request.input.files.length || request.input.folders?.length)
      throw new Error('Attach files and folders after the run finishes.');
    // A queued follow-up is text only; it would silently drop the chips' references and skill.
    if (request.policy?.references?.length || request.policy?.skills?.length)
      throw new Error('Send mentions and skills after this run finishes.');
    const text = request.input.text.trim();
    if (!text) throw new Error('Enter a follow-up.');
    if (voice && previous.runs.at(-1)?.status !== 'running')
      throw new Error('Review the pending request in Atd.');
    await http.queue(previous.id, {
      text,
      mode: voiceQueue ?? 'followUp',
      ...(voiceGuard ? { guard: voiceGuard } : {}),
    });
    return tasks.changedDetail(previous.id, holder);
  }
  const { text } = request.input;
  if (!text.trim() && !request.input.files.length)
    throw new Error('Enter a message or attach a file.');
  const taskId = await stageRunChoices(context.options(), request.taskId, request.policy);
  // Only a model picked for this run travels: the service selects the rest (`runModelSelection`),
  // so a follow-up stays on its last run's model as the picker shows. Without a policy the service
  // keeps the task's last tools and memory flag (or its defaults).
  const { policy } = request;
  const submitted = await http.submit({
    operationId: request.invocationId,
    ...(voice ? { voice } : {}),
    ...(taskId ? { taskId } : {}),
    // Chip ranges index the submitted text. The array is always sent: without it the transcript
    // treats the run as sent before chips were recorded and shows a leading `/skill:` token as a
    // skill chip. Folders likewise: an absent list marks input stored before folders.
    input: {
      ...request.input,
      chips: request.input.chips ?? [],
      folders: request.input.folders ?? [],
    },
    ...(policy?.model ? { model: policy.model } : {}),
    ...(policy?.contextChoice ? { contextChoice: policy.contextChoice } : {}),
    ...(policy?.thinkingLevel ? { thinkingLevel: policy.thinkingLevel } : {}),
    ...(policy ? { tools: snapshotToolsFor(policy.tools), memory: policy.memory } : {}),
    ...(policy?.computer ? { computer: policy.computer } : {}),
    ...(request.branchBefore ? { branchBefore: request.branchBefore } : {}),
    ...(request.sideChatOf ? { sideChatOf: request.sideChatOf } : {}),
    ...(screenshotText ? { screenshotText } : {}),
  });
  return settled(tasks, submitted.taskId, holder);
}

/**
 * What a run or follow-up on screenshot text asks the service to tell it (`scope`, `paragraphs`,
 * optional `turn`, and `output`), or undefined for any other run. Requires `output`.
 */
function screenshotFollowUp(request: SubmitRequest): ScreenshotTextFollowUp | undefined {
  const { screenshotText, output } = request;
  if (!screenshotText) return undefined;
  if (!output) throw new Error('A follow-up on screenshot text needs where its answer goes.');
  return { ...screenshotText, output: output.action };
}

/**
 * Runs a saved command through the service (`POST /v1/commands/:id/run`), which renders its
 * template, stages the skills and references it names, records its chips, marks the run as
 * command material and titles a new task after the command. The command must still be the one the
 * panel showed. A command run stages only its template's tokens: the panel sends no composer
 * chips with it, so the policy contributes its model, thinking level, tools and memory flag. A
 * launch from one of the command's shortcuts names it, so the service starts from its overrides,
 * and a run on text picked in a screenshot says so (`screenshotText`).
 */
async function runSavedCommand<S>(
  tasks: TaskClient<S>,
  context: SubmitContext,
  request: SubmitRequest,
  command: CommandDefinition,
  holder: S | undefined,
): Promise<TaskDetail> {
  if (!command.enabled || command.revision !== request.commandRevision)
    throw new Error('This command changed or was disabled. Review before running.');
  // A command run starts from its template, so it never replaces an earlier message.
  if (request.branchBefore) throw new Error('A command cannot replace an earlier message.');
  // A plugin command that does not prompt (runs in its plugin, opens a view or a surface) opens no
  // task; its launchers run it apart.
  if (command.dispatch !== undefined) throw new Error('This command runs in its plugin.');
  const options = context.options();
  if (!options) throw notConnected();
  const { policy } = request;
  const submitted = await runCommand(options, command.id, {
    operationId: request.invocationId,
    ...(request.taskId ? { taskId: request.taskId } : {}),
    input: request.input,
    ...(policy
      ? {
          policy: {
            tools: snapshotToolsFor(policy.tools),
            memory: policy.memory,
            ...(policy.model ? { model: policy.model } : {}),
            ...(policy.contextChoice ? { contextChoice: policy.contextChoice } : {}),
            ...(policy.thinkingLevel ? { thinkingLevel: policy.thinkingLevel } : {}),
          },
        }
      : {}),
    ...(policy?.computer ? { computer: policy.computer } : {}),
    ...(request.output ? { output: request.output } : {}),
    ...(request.shortcutId ? { shortcutId: request.shortcutId } : {}),
    ...(request.screenshotText
      ? {
          screenshotText: {
            scope: request.screenshotText.scope,
            paragraphs: request.screenshotText.paragraphs,
          },
        }
      : {}),
    ...(request.sideChatOf ? { sideChatOf: request.sideChatOf } : {}),
  });
  if ('dispatched' in submitted) throw new Error('This command ran in its plugin.');
  return settled(tasks, submitted.taskId, holder);
}

/** The submitted task's detail, after every client view hears of the change. */
async function settled<S>(tasks: TaskClient<S>, taskId: string, holder?: S): Promise<TaskDetail> {
  const detail = await tasks.changedDetail(taskId, holder);
  tasks.host.broadcast();
  return detail;
}
