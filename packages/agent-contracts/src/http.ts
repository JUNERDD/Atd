import { Type, type Static } from 'typebox';
import { QueueGuardSchema, SpokenTurnSchema } from './spoken-turn.js';
import { AskedPageSchema } from './asked-page.js';
import { ScreenshotTextFollowUpSchema } from './capture-answer.js';
import { ComputerRunRequestSchema } from './computer-grants.js';
import { Identifier, OperationId, SessionEntryId } from './identifiers.js';
import { RunContextChoiceSchema } from './model-aliases.js';
import { PermissionAnswerSchema, PermissionRequestSchema } from './confirms.js';
import { ThinkingLevelSchema } from './models.js';
import { ResourceRefSchema, StoredResourceSchema } from './resources.js';
import {
  QueueStateSchema,
  ServiceBlockSchema,
  TaskSnapshotSchema,
  TaskSummarySchema,
} from './snapshot.js';
import {
  AgentTaskSchema,
  ModelSelectionSchema,
  ServiceToolIdSchema,
  TaskInputSchema,
} from './task.js';

/** Run acceptance; repeats with the same operationId return the original run. */
export const SubmitTaskRequestSchema = Type.Object(
  {
    operationId: OperationId,
    voice: Type.Optional(SpokenTurnSchema),
    taskId: Type.Optional(Type.Union([Identifier, Type.Null()])),
    input: TaskInputSchema,
    /**
     * The model picked for the run, or the fixed model of the command it starts from. Absent keeps
     * the model of the task's last run while its connection is saved, else the default connection's
     * default model (`runModelSelection`).
     */
    model: Type.Optional(ModelSelectionSchema),
    contextChoice: Type.Optional(RunContextChoiceSchema),
    /** Absent uses the connection's saved level, else the model's default or `off`. */
    thinkingLevel: Type.Optional(ThinkingLevelSchema),
    /**
     * Snapshot tools frozen onto the run (`snapshotToolsFor` maps a five-tool grant). Absent keeps
     * the tools of the task's last run, else `DEFAULT_RUN_TOOLS`.
     */
    tools: Type.Optional(Type.Array(ServiceToolIdSchema, { uniqueItems: true })),
    /** Whether the run reads and learns memory. Absent keeps the task's last run's flag, else on. */
    memory: Type.Optional(Type.Boolean()),
    /**
     * Replace this user message entry of the task instead of appending (`RunSnapshot.branchBefore`).
     * Requires `taskId`; the entry must be a user message on the task's current branch.
     */
    branchBefore: Type.Optional(SessionEntryId),
    /**
     * Set when the client launches a saved command: `input.text` is the command's rendered
     * template, which submit takes as given since it never loads the command. Frozen as
     * `RunSnapshot.fromCommand`.
     */
    fromCommand: Type.Optional(Type.Literal(true)),
    /**
     * Starts the new task as a side chat of this conversation: a command launched from inside the
     * conversation runs in its own task, shown over it, and the conversation lists it. Only for a
     * new task (no `taskId`), and the conversation must exist. Frozen as `AgentTask.sideChatOf`.
     */
    sideChatOf: Type.Optional(Identifier),
    /**
     * Registered computer targets the run may act on, and its default browser, frozen as
     * `RunSnapshot.computer`. Absent keeps the task's last run's bindings and default browser
     * (never an automation's grant), else no computer use.
     */
    computer: Type.Optional(ComputerRunRequestSchema),
    /**
     * Screenshot-text answer format (`ScreenshotTextFollowUp`): used both when starting/repeating
     * a free-form Ask on screenshot text (requires non-empty `input.selection`) and on a follow-up
     * that makes a new version of a screenshot-text run's answer on an existing task; absent for
     * every other run.
     */
    screenshotText: Type.Optional(ScreenshotTextFollowUpSchema),
    /**
     * The web page an ask from Atd for Chrome came from (`AskedPageSchema`), which the service tells
     * this run in hidden run material while `input.text` stays the person's words. Never with
     * `screenshotText`, which tells the run something else.
     */
    page: Type.Optional(AskedPageSchema),
  },
  { additionalProperties: false },
);
export type SubmitTaskRequest = Static<typeof SubmitTaskRequestSchema>;

export const SubmitTaskResponseSchema = Type.Object(
  {
    taskId: Identifier,
    runId: Identifier,
    duplicate: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type SubmitTaskResponse = Static<typeof SubmitTaskResponseSchema>;

export const TaskResponseSchema = Type.Object(
  {
    task: AgentTaskSchema,
  },
  { additionalProperties: false },
);
export type TaskResponse = Static<typeof TaskResponseSchema>;

/**
 * Stop withdraws the messages still queued on the run: Pi's abort would otherwise deliver them
 * with a later prompt. `unsent` returns them so the client restores them to its draft.
 */
export const CancelRunResponseSchema = Type.Object(
  {
    task: AgentTaskSchema,
    unsent: QueueStateSchema,
  },
  { additionalProperties: false },
);
export type CancelRunResponse = Static<typeof CancelRunResponseSchema>;

/** Reply to a pending confirm; revision mismatch rejects the reply as stale. */
export const ConfirmReplyRequestSchema = Type.Object(
  {
    requestId: Identifier,
    revision: Type.Integer({ minimum: 1 }),
    answer: PermissionAnswerSchema,
  },
  { additionalProperties: false },
);
export type ConfirmReplyRequest = Static<typeof ConfirmReplyRequestSchema>;

export const ConfirmReplyResponseSchema = Type.Object(
  {
    request: PermissionRequestSchema,
    resolved: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type ConfirmReplyResponse = Static<typeof ConfirmReplyResponseSchema>;

/** Queue a mid-run message on the active run; rejects when no run is active. */
export const QueueMessageRequestSchema = Type.Object(
  {
    text: Type.String({ minLength: 1, maxLength: 100000 }),
    guard: Type.Optional(QueueGuardSchema),
    mode: Type.Union([Type.Literal('followUp'), Type.Literal('steer')]),
  },
  { additionalProperties: false },
);
export type QueueMessageRequest = Static<typeof QueueMessageRequestSchema>;

/** Resource upload metadata; bytes travel as the raw request body. */
export const ResourceUploadResponseSchema = Type.Object(
  {
    resource: ResourceRefSchema,
  },
  { additionalProperties: false },
);
export type ResourceUploadResponse = Static<typeof ResourceUploadResponseSchema>;

export const SnapshotResponseSchema = Type.Object(
  {
    snapshot: TaskSnapshotSchema,
  },
  { additionalProperties: false },
);
export type SnapshotResponse = Static<typeof SnapshotResponseSchema>;

/** `GET /v1/tasks/:taskId/summary`: the task without its session, as of `(epoch, seq)`. */
export const TaskSummaryResponseSchema = Type.Object(
  {
    summary: TaskSummarySchema,
    epoch: Type.Integer({ minimum: 0 }),
    seq: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type TaskSummaryResponse = Static<typeof TaskSummaryResponseSchema>;

/** Ledger record shape the service persists; T2 extends it with migration fields. */
export const LedgerDataSchema = Type.Object(
  {
    version: Type.Literal(1),
    tasks: Type.Array(AgentTaskSchema),
    /** operationId -> { taskId, runId }; the idempotency index. */
    operations: Type.Record(
      Type.String(),
      Type.Object({ taskId: Identifier, runId: Identifier }, { additionalProperties: false }),
    ),
    /** Every stored resource; clients receive only each row's `ResourceRef` part. */
    resources: Type.Array(StoredResourceSchema),
    /** Serialized pending confirms; recovery revalidates them. */
    pendingConfirms: Type.Array(PermissionRequestSchema),
    /**
     * Desktop capability requests builds before the shell modules persisted. Nothing writes them
     * now; recovery clears what an older ledger still holds.
     */
    pendingCapabilities: Type.Array(
      Type.Object(
        {
          id: Identifier,
          revision: Type.Integer({ minimum: 1 }),
          capability: Type.String({ maxLength: 64 }),
          input: Type.Unknown(),
          taskId: Identifier,
          runId: Identifier,
          executionId: Type.String({ maxLength: 256 }),
          operationId: Type.String({ maxLength: 128 }),
          expiresAt: Type.String(),
          createdAt: Type.String(),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type LedgerData = Static<typeof LedgerDataSchema>;

/**
 * `GET /v1/tasks/:taskId/children/:childKey/transcript` (childKey URL-encoded). The service
 * resolves the child through the parent's `app-child` entry; `live` is true while the child runs,
 * and later `child.transcript.patch` events continue from `revision`.
 */
export const ChildTranscriptResponseSchema = Type.Object(
  {
    childKey: Type.String({ minLength: 1, maxLength: 512 }),
    revision: Type.Integer({ minimum: 0 }),
    live: Type.Boolean(),
    blocks: Type.Array(ServiceBlockSchema),
  },
  { additionalProperties: false },
);
export type ChildTranscriptResponse = Static<typeof ChildTranscriptResponseSchema>;
