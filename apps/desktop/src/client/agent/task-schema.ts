import { Type, type Static } from 'typebox';
import {
  ANSWER_PREVIEW_CHARS,
  SpokenOpenSchema,
  SpokenTurnSchema,
  SpokenCommandStepSchema,
  SpokenContinuationSchema,
  CaptureAnswerActionSchema,
  ComputerRunBrowserSchema,
  InputChipRangeSchema,
  MessageUsageSchema,
  MAX_FOLDERS,
  MAX_INPUT_CHIPS,
  TaskNextStepsSchema,
  TaskOriginSchema,
  VoiceBriefSchema,
} from '@atd/agent-contracts';
import { ArgumentValuesSchema, CommandSchema, Identifier, ToolIdSchema } from './command-schema';
import {
  FrozenModelSchema,
  ModelThinkingLevelSchema,
  type ModelThinkingLevel,
} from '../providers/schema';
import {
  DEFAULT_PERMISSION_TIER,
  PermissionTierSchema,
  type PermissionTier,
} from './permission-schema';

export const FileRefSchema = Type.Object(
  {
    id: Identifier,
    name: Type.String({ maxLength: 255 }),
    size: Type.Integer({ minimum: 0 }),
    type: Type.String({ maxLength: 100 }),
  },
  { additionalProperties: false },
);
export type FileRef = Static<typeof FileRefSchema>;
export const InputSchema = Type.Object(
  {
    text: Type.String({ maxLength: 100000 }),
    source: Type.Union([
      Type.Literal('manual'),
      Type.Literal('selection'),
      Type.Literal('clipboard'),
      Type.Literal('screenshot'),
      Type.Literal('recording'),
      Type.Literal('none'),
    ]),
    capturedAt: Type.String(),
    selection: Type.String({ maxLength: 100000 }),
    clipboard: Type.String({ maxLength: 100000 }),
    files: Type.Array(FileRefSchema, { maxItems: 10 }),
    arguments: ArgumentValuesSchema,
    /** The service's chip records (`TaskInput.chips`), passed through unchanged. */
    chips: Type.Optional(Type.Array(InputChipRangeSchema, { maxItems: MAX_INPUT_CHIPS })),
    /**
     * Ids of the shell-registered folders the message grants its task (`TaskInput.folders`).
     * Submit always sends the array; input stored before folders has none.
     */
    folders: Type.Optional(Type.Array(Identifier, { maxItems: MAX_FOLDERS })),
  },
  { additionalProperties: false },
);
export type TaskInput = Static<typeof InputSchema>;

// v1 history keeps its original model snapshot; new submissions freeze the full model definition.
// T6 pure client: service models may use any Pi provider id (T2 additive); the
// narrowed openai-only shape stays for history, new runs use the open shape.
export const ResolvedModelSchema = Type.Union([
  FrozenModelSchema,
  Type.Object(
    {
      connectionId: Type.String({ maxLength: 4096 }),
      modelId: Type.String({ maxLength: 256 }),
      provider: Type.String({ minLength: 1, maxLength: 256 }),
      baseUrl: Type.String({ maxLength: 2048 }),
    },
    { additionalProperties: false },
  ),
]);
export type ResolvedModel = Static<typeof ResolvedModelSchema>;
export const RunStatusSchema = Type.Union([
  Type.Literal('queued'),
  Type.Literal('running'),
  Type.Literal('awaiting_input'),
  Type.Literal('awaiting_confirmation'),
  Type.Literal('stopping'),
  Type.Literal('stopped'),
  Type.Literal('completed'),
  Type.Literal('failed'),
  Type.Literal('cancelled'),
  Type.Literal('interrupted'),
  // T6: service `unknown` (outcome could not be established after a crash).
  Type.Literal('unknown'),
]);
export type RunStatus = Static<typeof RunStatusSchema>;

export const RunSnapshotSchema = Type.Object(
  {
    command: Type.Union([CommandSchema, Type.Null()]),
    definition: Type.Union([Type.Literal('current'), Type.Literal('saved')]),
    input: InputSchema,
    instructions: Type.String(),
    model: ResolvedModelSchema,
    /** Frozen at acceptance; runs saved before thinking levels existed ran with reasoning off. */
    thinkingLevel: Type.Optional(ModelThinkingLevelSchema),
    /** Frozen per-run context window when selected or overridden. */
    contextWindow: Type.Optional(Type.Integer({ minimum: 1 })),
    tools: Type.Array(ToolIdSchema),
    memory: Type.Boolean(),
    /** The run's prompt came from a saved command, including a replacement of that prompt. */
    lite: Type.Optional(Type.Literal(true)),
    fromCommand: Type.Optional(Type.Literal(true)),
    fromCapture: Type.Optional(Type.Literal(true)),
    captureOutput: Type.Optional(CaptureAnswerActionSchema),
    /**
     * The registered computer targets the run may act on, in the background (the host may finish
     * a step on an app in the foreground, `ComputerDelivery`), and its default browser: `chrome`
     * for a task started from Atd for Chrome (`isChromeSnapshot`); absent without computer use.
     */
    computer: Type.Optional(
      Type.Object(
        { bindingIds: Type.Array(Identifier), browser: Type.Optional(ComputerRunBrowserSchema) },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type RunSnapshot = Static<typeof RunSnapshotSchema>;
export const RunSchema = Type.Object(
  {
    id: Identifier,
    invocationId: Identifier,
    createdAt: Type.String(),
    status: RunStatusSchema,
    voice: Type.Optional(SpokenTurnSchema),
    voiceStep: Type.Optional(SpokenCommandStepSchema),
    voiceContinuation: Type.Optional(SpokenContinuationSchema),
    voiceIntermediate: Type.Optional(Type.Literal(true)),
    voiceOpen: Type.Optional(SpokenOpenSchema),
    voiceBrief: Type.Optional(VoiceBriefSchema),
    error: Type.String(),
    snapshot: RunSnapshotSchema,
    /** What the request for the run's suggested next steps used, once it answered. */
    nextStepsUsage: Type.Optional(MessageUsageSchema),
    /** The opening of the run's final answer, one paragraph; only on a `completed` run. */
    answerPreview: Type.Optional(Type.String({ minLength: 1, maxLength: ANSWER_PREVIEW_CHARS })),
    /** A settled result nobody has opened yet; absent once read (`AgentBridge.markTaskRead`). */
    unread: Type.Optional(Type.Literal(true)),
  },
  { additionalProperties: false },
);
export type TaskRun = Static<typeof RunSchema>;
export const TaskSchema = Type.Object(
  {
    id: Identifier,
    title: Type.String(),
    /** An asynchronous summary title is still pending; `title` remains the readable fallback. */
    titleGeneration: Type.Optional(Type.Literal('pending')),
    createdAt: Type.String(),
    updatedAt: Type.String(),
    sessionFile: Type.Union([Type.String(), Type.Null()]),
    runs: Type.Array(RunSchema),
    legacy: Type.Union([
      Type.Object({ prompt: Type.String(), attachments: Type.Array(FileRefSchema) }),
      Type.Null(),
    ]),
    /** Frozen from the Settings default when the task is created; tasks saved before tiers existed prompt for everything. */
    permissionTier: Type.Optional(PermissionTierSchema),
    /** Set when a user app's backend started the task; absent for the user's own tasks. */
    origin: Type.Optional(TaskOriginSchema),
    /**
     * The conversation this task is a side chat of (a command launched from inside it ran here);
     * absent for every other task. The conversation may have been deleted since.
     */
    sideChatOf: Type.Optional(Identifier),
    /** Pinned to the top of the task list; absent when it is not. */
    pinned: Type.Optional(Type.Literal(true)),
    /**
     * Suggested next steps for the last run once it completed normally: `pending` while they are
     * generated, then `ready` with the items (`next-steps.ts`).
     */
    nextSteps: Type.Optional(TaskNextStepsSchema),
  },
  { additionalProperties: false },
);
export type AgentTask = Static<typeof TaskSchema>;

const ArtifactLocationSchema = Type.Object(
  {
    name: Type.String(),
    path: Type.String(),
    size: Type.Number(),
    fingerprint: Type.String(),
  },
  { additionalProperties: false },
);

export const ArtifactSchema = Type.Object(
  {
    id: Identifier,
    taskId: Identifier,
    runId: Identifier,
    name: Type.String(),
    path: Type.String(),
    size: Type.Number(),
    fingerprint: Type.String(),
    relocation: Type.Union([ArtifactLocationSchema, Type.Null()]),
    partial: Type.Boolean(),
    status: Type.Union([
      Type.Literal('available'),
      Type.Literal('missing'),
      Type.Literal('changed'),
    ]),
  },
  { additionalProperties: false },
);
export type Artifact = Static<typeof ArtifactSchema>;

/** Relinking keeps the produced file's original identity intact. */
export function artifactLocation(file: Artifact) {
  return file.relocation ?? file;
}
/** The thinking level this run was accepted with; runs saved before the control existed used 'off'. */
export function runThinkingLevel(snapshot: RunSnapshot): ModelThinkingLevel {
  return snapshot.thinkingLevel ?? 'off';
}
/** The tier guarding this task's tool calls; tasks created before tiers existed take the default. */
export function taskPermissionTier(task: AgentTask): PermissionTier {
  return task.permissionTier ?? DEFAULT_PERMISSION_TIER;
}
export function isActive(status: RunStatus | undefined): boolean {
  return (
    status !== undefined &&
    ['queued', 'running', 'awaiting_input', 'awaiting_confirmation', 'stopping'].includes(status)
  );
}
export function emptyInput(): TaskInput {
  return {
    text: '',
    source: 'manual',
    capturedAt: '',
    selection: '',
    clipboard: '',
    files: [],
    arguments: {},
  };
}
