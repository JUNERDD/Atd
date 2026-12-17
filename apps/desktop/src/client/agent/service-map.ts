import { Value } from 'typebox/value';
import {
  ProductArtifactSchema,
  ToolBlockDetailsSchema,
  type AgentTask as ServiceTask,
  type CapabilityRequest as ServiceCapability,
  type PermissionRequest as ServiceRequest,
  type ServiceBlock,
  type TaskContextState,
  type TaskRun as ServiceRun,
  type TaskSnapshot as ServiceSnapshot,
  type TaskSummary as ServiceSummary,
  type MessageUsage,
  type ProductArtifact,
  type ToolBlockDetails,
} from '@atd/agent-contracts';
import type { ToolId } from './command-schema';
import type { AgentTask, FileRef, RunSnapshot, TaskInput, TaskRun } from './task-schema';
import type { PermissionRequest } from './permission-schema';
import type { AssistantUsage, Block, QueueState, ToolDetails } from './transcript-schema';
import type { TaskDetail } from './bridge';

const DESKTOP_TOOL_IDS: ReadonlySet<string> = new Set<ToolId>([
  'read',
  'write',
  'edit',
  'bash',
  'command',
]);

/** A task's desktop state without its session: what the task list and pending prompts need. */
export interface TaskSummaryState {
  task: AgentTask;
  requests: PermissionRequest[];
  queue: QueueState;
  capabilities: NonNullable<TaskDetail['capabilities']>;
}

/** A task's session as the desktop shows it: its transcript and context usage. */
export interface TaskTranscript {
  revision: number;
  blocks: Block[];
  context: TaskContextState;
}

/** Maps a service task summary (or the summary part of a snapshot) to the desktop shape. */
export function mapSummary(summary: ServiceSummary): TaskSummaryState {
  return {
    task: mapTask(summary.task),
    requests: summary.requests.map(mapRequest),
    queue: { ...summary.queue },
    capabilities: summary.capabilities.map((cap) => ({
      id: cap.id,
      capability: cap.capability,
      runId: cap.runId,
      executionId: cap.executionId,
      expiresAt: cap.expiresAt,
    })),
  };
}

/** Maps the session part of a service task snapshot (no Pi projection). */
export function mapTranscript(snapshot: ServiceSnapshot): TaskTranscript {
  return {
    revision: snapshot.revision,
    blocks: snapshot.blocks.map(mapBlock),
    context: { ...snapshot.context },
  };
}

/** The detail a consumer seeds from: the summary plus the transcript. */
export function taskDetail(summary: TaskSummaryState, transcript: TaskTranscript): TaskDetail {
  const { task, requests, queue, capabilities } = summary;
  return { task, artifacts: [], requests, queue, capabilities, ...transcript };
}

export function mapTask(task: ServiceTask): AgentTask {
  return {
    id: task.id,
    title: task.title,
    ...(task.titleGeneration ? { titleGeneration: task.titleGeneration } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    sessionFile: task.sessionFile,
    runs: task.runs.map(mapRun),
    legacy: null,
    ...(task.permissionTier ? { permissionTier: task.permissionTier } : {}),
    ...(task.origin ? { origin: { ...task.origin } } : {}),
    ...(task.sideChatOf ? { sideChatOf: task.sideChatOf } : {}),
    ...(task.pinned ? { pinned: true as const } : {}),
    ...(task.nextSteps ? { nextSteps: task.nextSteps } : {}),
  };
}

function mapRun(run: ServiceRun): TaskRun {
  return {
    id: run.id,
    invocationId: run.operationId,
    createdAt: run.createdAt,
    status: run.status,
    ...(run.voice ? { voice: run.voice } : {}),
    ...(run.voiceOpen ? { voiceOpen: run.voiceOpen } : {}),
    ...(run.voiceStep ? { voiceStep: run.voiceStep } : {}),
    ...(run.voiceContinuation ? { voiceContinuation: run.voiceContinuation } : {}),
    ...(run.voiceIntermediate ? { voiceIntermediate: true } : {}),
    ...(run.voiceBrief ? { voiceBrief: run.voiceBrief } : {}),
    error: run.error,
    snapshot: mapRunSnapshot(run),
    ...(run.nextStepsUsage ? { nextStepsUsage: run.nextStepsUsage } : {}),
    ...(run.answerPreview ? { answerPreview: run.answerPreview } : {}),
    ...(run.unread ? { unread: true as const } : {}),
  };
}

function mapRunSnapshot(run: ServiceRun): RunSnapshot {
  const input: TaskInput = {
    text: run.snapshot.input.text,
    source: run.snapshot.input.source,
    capturedAt: run.snapshot.input.capturedAt,
    selection: run.snapshot.input.selection,
    clipboard: run.snapshot.input.clipboard,
    files: run.snapshot.input.files.map((file): FileRef => ({
      id: file.id,
      name: file.name,
      size: file.size,
      type: file.type,
    })),
    arguments: { ...run.snapshot.input.arguments },
    ...(run.snapshot.input.chips ? { chips: structuredClone(run.snapshot.input.chips) } : {}),
  };
  return {
    command: null,
    definition: 'current',
    input,
    instructions: run.snapshot.instructions,
    model: {
      connectionId: run.snapshot.model.connectionId,
      modelId: run.snapshot.model.modelId,
      provider: run.snapshot.model.provider,
      baseUrl: run.snapshot.model.baseUrl,
    },
    ...(run.snapshot.thinkingLevel ? { thinkingLevel: run.snapshot.thinkingLevel } : {}),
    ...(run.snapshot.contextWindow ? { contextWindow: run.snapshot.contextWindow } : {}),
    // The desktop run snapshot lists command-policy tools only; grep/find/ls and ask_user are
    // service-side snapshot tools without a desktop policy entry.
    tools: run.snapshot.tools.filter((tool): tool is ToolId => DESKTOP_TOOL_IDS.has(tool)),
    memory: run.snapshot.memory,
    ...(run.snapshot.lite ? { lite: true } : {}),
    ...(run.snapshot.fromCommand ? { fromCommand: true as const } : {}),
    ...(run.snapshot.fromCapture ? { fromCapture: true as const } : {}),
    ...(run.snapshot.captureOutput ? { captureOutput: run.snapshot.captureOutput } : {}),
    ...(run.snapshot.computer
      ? {
          computer: {
            bindingIds: [...run.snapshot.computer.bindingIds],
            ...(run.snapshot.computer.browser ? { browser: run.snapshot.computer.browser } : {}),
          },
        }
      : {}),
  };
}

export function mapRequest(request: ServiceRequest): PermissionRequest {
  if (request.kind === 'confirmation') {
    return {
      kind: 'confirmation',
      id: request.id,
      revision: request.revision,
      taskId: request.taskId,
      runId: request.runId,
      toolCallId: request.toolCallId,
      executionId: request.executionId,
      scope: request.scope,
      title: request.title,
      detail: request.detail,
      ...(request.allowlistEntry ? { allowlistEntry: request.allowlistEntry } : {}),
      ...(request.review ? { review: request.review } : {}),
      ...(request.forcedBy ? { forcedBy: { ...request.forcedBy } } : {}),
      ...(request.askAlways ? { askAlways: request.askAlways } : {}),
      ...(request.voiceApproval ? { voiceApproval: request.voiceApproval } : {}),
    };
  }
  return {
    kind: 'input',
    id: request.id,
    revision: request.revision,
    taskId: request.taskId,
    runId: request.runId,
    toolCallId: request.toolCallId,
    executionId: request.executionId,
    title: request.title,
    options: [...request.options],
    ...(request.voiceDraft ? { voiceDraft: request.voiceDraft } : {}),
  };
}

/**
 * Splits service tool details into the desktop shape: the edit diff keeps its dedicated `diff`
 * field, every other variant rides in `data`, and the call's product artifact rides beside them.
 * Service events reach main as unchecked JSON, so details or an artifact that fail the contract
 * are dropped here and the row falls back to its output text.
 */
function mapToolDetails(
  details: ToolBlockDetails | undefined,
  artifact: ProductArtifact | undefined,
): ToolDetails {
  const none: ToolDetails = {
    diff: '',
    truncated: false,
    fullOutputPath: '',
    ...(artifact && Value.Check(ProductArtifactSchema, artifact) ? { artifact } : {}),
  };
  if (details === undefined || !Value.Check(ToolBlockDetailsSchema, details)) return none;
  if (details.type === 'diff') return { ...none, diff: details.diff, truncated: details.truncated };
  return { ...none, data: details };
}

/** What the service copies onto every block of one assistant message, as the desktop keeps it. */
function messageFields(block: { usage?: MessageUsage; firstTokenAt?: number }): {
  usage?: AssistantUsage;
  firstTokenAt?: number;
} {
  return {
    ...(block.usage ? { usage: { ...block.usage } } : {}),
    ...(block.firstTokenAt === undefined ? {} : { firstTokenAt: block.firstTokenAt }),
  };
}

export function mapBlock(block: ServiceBlock): Block {
  const base = {
    id: block.id,
    runId: block.runId,
    timestamp: block.timestamp,
    endedAt: block.endedAt,
  };
  switch (block.kind) {
    case 'user':
      return {
        kind: 'user',
        ...base,
        text: block.text,
        ...(block.prompt ? { prompt: true } : {}),
        ...(block.entryId ? { entryId: block.entryId } : {}),
      };
    case 'assistant':
      return {
        kind: 'assistant',
        ...base,
        text: block.text,
        streaming: block.streaming,
        stopReason: block.stopReason,
        error: block.error,
        ...messageFields(block),
      };
    case 'thinking':
      return {
        kind: 'thinking',
        ...base,
        text: block.text,
        streaming: block.streaming,
        redacted: block.redacted,
        durationMs: block.durationMs ?? null,
        ...messageFields(block),
      };
    case 'tool':
      return {
        kind: 'tool',
        ...base,
        callId: block.callId,
        name: block.name,
        args: { ...(block.args as Record<string, unknown>) },
        status: block.status,
        ...(block.streaming === undefined ? {} : { streaming: block.streaming }),
        output: block.output,
        partial: block.partial,
        details: mapToolDetails(block.details, block.artifact),
        permission: block.permission
          ? { scope: block.permission.scope, outcome: block.permission.outcome }
          : null,
        ...(block.pluginEffects?.length
          ? { pluginEffects: block.pluginEffects.map((effect) => ({ ...effect })) }
          : {}),
        ...messageFields(block),
      };
    case 'question':
      return {
        kind: 'question',
        ...base,
        callId: block.callId,
        title: block.title,
        options: [...block.options],
        status: block.status,
        answer: block.answer,
        skipped: block.skipped,
        ...messageFields(block),
      };
    case 'system':
      return { kind: 'system', ...base, level: block.level, text: block.text };
    case 'compaction':
      return {
        kind: 'compaction',
        ...base,
        status: block.status,
        reason: block.reason,
        summary: block.summary,
        tokensBefore: block.tokensBefore,
        tokensAfter: block.tokensAfter,
        error: block.error,
      };
    case 'retry':
      return {
        kind: 'retry',
        ...base,
        attempt: block.attempt,
        maxAttempts: block.maxAttempts,
        error: block.error,
      };
    case 'pluginEffect':
      return {
        kind: 'pluginEffect',
        ...base,
        effect: block.effect,
        pluginId: block.pluginId,
        pluginName: block.pluginName,
        ...(block.reason ? { reason: block.reason } : {}),
      };
    default: {
      const _exhaustive: never = block;
      throw new Error(`Unsupported service block: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

export function mapQueue(queue: QueueState): QueueState {
  return { steering: [...queue.steering], followUp: [...queue.followUp] };
}

export function serviceCapabilityId(cap: ServiceCapability): string {
  return `${cap.capability}:${cap.id}`;
}
