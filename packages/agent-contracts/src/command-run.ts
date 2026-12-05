import { Type, type Static } from 'typebox';
import { CommandScreenshotTextSchema } from './capture-answer.js';
import { CommandOutputSchema } from './command-output.js';
import { ComputerRunRequestSchema } from './computer-grants.js';
import { SubmitTaskResponseSchema, type SubmitTaskResponse } from './http.js';
import { Identifier, OperationId } from './identifiers.js';
import { RunContextChoiceSchema } from './model-aliases.js';
import { ThinkingLevelSchema } from './models.js';
import { ModelSelectionSchema, ServiceToolIdSchema, TaskInputSchema } from './task.js';
import { SlotSubjectSchema } from './ui-slots.js';

/**
 * How a saved command runs: the model and reasoning level it asks for, the run-time picks that
 * override them, and the launch request itself.
 */

/** The model a command runs with: the run's own selection (`inherit`), one fixed model, or a named alias. */
export const CommandModelSchema = Type.Union([
  Type.Object({ mode: Type.Literal('inherit') }, { additionalProperties: false }),
  Type.Object(
    {
      mode: Type.Literal('fixed'),
      connectionId: Type.String({ maxLength: 4096 }),
      modelId: Type.String({ minLength: 1, maxLength: 256 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      mode: Type.Literal('alias'),
      aliasId: Identifier,
    },
    { additionalProperties: false },
  ),
]);
export type CommandModel = Static<typeof CommandModelSchema>;

/**
 * The reasoning level a command asks for, whichever model runs it: `inherit` asks for none, so the
 * connection's default level applies. A run-time pick wins over it (`commandThinkingLevel`), and
 * the run clamps it to what the model supports.
 */
export const CommandThinkingLevelSchema = Type.Union([
  Type.Literal('inherit'),
  ThinkingLevelSchema,
]);
export type CommandThinkingLevel = Static<typeof CommandThinkingLevelSchema>;

/**
 * Run-time picks over a command's saved settings, as the panel's pickers set them; each absent
 * field keeps the command's own. A picked model wins over the command's fixed model
 * (`runModelSelection`), and a picked level over the command's level (`commandThinkingLevel`).
 */
export const CommandRunPolicySchema = Type.Object(
  {
    model: Type.Optional(ModelSelectionSchema),
    contextChoice: Type.Optional(RunContextChoiceSchema),
    thinkingLevel: Type.Optional(ThinkingLevelSchema),
    tools: Type.Optional(Type.Array(ServiceToolIdSchema, { uniqueItems: true })),
    memory: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type CommandRunPolicy = Static<typeof CommandRunPolicySchema>;

/**
 * `POST /v1/commands/:id/run`: launches a saved command, the user's own or a plugin's, as one run.
 * Every launcher takes this path: the service renders the template with `input`, stages the
 * skills and references the template names, shows its tokens as the run's chips (the input's own
 * chips are replaced), freezes the text as command material and titles a new task after the
 * command. 404 for an unknown command, 409 for a disabled one or a busy task, 400 for input the
 * template cannot run with.
 */
export const CommandRunRequestSchema = Type.Object(
  {
    /** Repeats with the same id answer the original run (`duplicate: true`). */
    operationId: OperationId,
    /** The task to run in; absent starts a new task. */
    taskId: Type.Optional(Identifier),
    /** What the template reads: the `{{input}}` text, argument values, files and captures. */
    input: TaskInputSchema,
    policy: Type.Optional(CommandRunPolicySchema),
    /**
     * Where this run's answer goes, picked for this launch over the command's saved output; never
     * remembered. It decides what the run's hidden instructions tell the model (`outputInstruction`).
     */
    output: Type.Optional(CommandOutputSchema),
    /** Starts the new task as a side chat of this conversation (`SubmitTaskRequest.sideChatOf`). */
    sideChatOf: Type.Optional(Identifier),
    /**
     * The command shortcut that launched the run. Its overrides stand in for the command's output,
     * model and reasoning level where the request leaves them out (`shortcutRunSettings`), and the
     * keys it pins keep their remembered values. 409 when the command has no such shortcut, so a
     * run never starts with half of a deleted shortcut's settings. Absent for every other launch.
     */
    shortcutId: Type.Optional(Identifier),
    /** Registered computer targets the run may act on (`SubmitTaskRequest.computer`). */
    computer: Type.Optional(ComputerRunRequestSchema),
    /**
     * The run reads text recognized in a screenshot (`CommandScreenshotText`): `input.selection`
     * holds the paragraphs in the capture grammar's blocks, and `input.files` the screenshot and
     * its screen context, which the run attaches whatever the command's input accepts. Where its
     * answer goes is `output` (else the command's saved output), which the hidden instructions
     * describe in that grammar. Absent for every other run.
     */
    screenshotText: Type.Optional(CommandScreenshotTextSchema),
    /**
     * What an item menu entry runs on (`itemMenu:<entity>`), handed to a `runtime` command's
     * function; a prompt command ignores it. Absent for every other launch.
     */
    subject: Type.Optional(SlotSubjectSchema),
  },
  { additionalProperties: false },
);
export type CommandRunRequest = Static<typeof CommandRunRequestSchema>;

/**
 * A command run is accepted like a task submit, except a plugin command whose handler runs in its
 * plugin's runtime: that answers `{dispatched: true}` once the plugin's function returned, and
 * opens no task (whatever tasks the function creates are its own).
 */
export const CommandRunResponseSchema = Type.Union([
  SubmitTaskResponseSchema,
  Type.Object({ dispatched: Type.Literal(true) }, { additionalProperties: false }),
]);
export type CommandRunResponse = SubmitTaskResponse | { dispatched: true };
