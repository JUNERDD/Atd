import { Type, type Static } from 'typebox';
import { CommandOutputSchema } from './command-output.js';
import { Identifier, OperationId } from './identifiers.js';
import { MAX_RUN_REFERENCES, RunReferenceSchema } from './references.js';
import { MAX_RUN_SKILLS, SkillName } from './skills.js';
import { PluginRevisionSchema } from './plugin-revisions.js';

/** Correlation only. Neither task metadata nor a completed run grants permission to play audio. */
export const SpokenTurnSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal('panelAsk'), Type.Literal('call')]),
    sessionId: Identifier,
    turnId: Identifier,
    /** Null targets a new conversation, including a freshly staged task id. */
    expectedRunId: Type.Union([Identifier, Type.Null()]),
  },
  { additionalProperties: false },
);
export type SpokenTurn = Static<typeof SpokenTurnSchema>;

export const QueueGuardSchema = Type.Object(
  { expectedRunId: Identifier, operationId: OperationId },
  { additionalProperties: false },
);
export type QueueGuard = Static<typeof QueueGuardSchema>;

export const VOICE_BRIEF_MAX_CHARS = 120;
export const VoiceBriefSchema = Type.String({ minLength: 1, maxLength: VOICE_BRIEF_MAX_CHARS });

/** A command's catalog revision alone does not identify the installed plugin's code. */
export const SpokenPluginSchema = Type.Object(
  {
    pluginId: Type.String({ minLength: 1, maxLength: 64 }),
    revision: PluginRevisionSchema,
    fingerprint: Type.String({ pattern: '^[0-9a-f]{64}$' }),
    dispatch: Type.Enum(['prompt', 'runtime', 'view', 'surface']),
    destination: Type.String({ minLength: 1, maxLength: 128 }),
    /** The next command that will receive returned text, for the approval card. */
    forwardsTo: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  },
  { additionalProperties: false },
);
export type SpokenPlugin = Static<typeof SpokenPluginSchema>;

/** Neither a function returning nor a window appearing verifies any external change. */
export const SpokenReceiptSchema = Type.Enum(['returned', 'shown', 'text']);
/** The completed step is kept even if its successor could not be accepted. */
export const SpokenHaltSchema = Type.Enum(['missingText', 'unavailable', 'incomplete', 'declined']);

/** Template tokens belong to this step, never to the next message on the task. A null
 * MCP selection inherits the caller's all-enabled binding. An empty list binds none. */
const SpokenScope = Type.Object(
  {
    roleId: Type.String({ minLength: 1, maxLength: 128 }),
    roleRevision: Type.String({ minLength: 1, maxLength: 256 }),
    mcpTools: Type.Union([
      Type.Null(),
      Type.Array(
        Type.Object(
          { connectionId: Identifier, tool: Type.String({ minLength: 1, maxLength: 256 }) },
          { additionalProperties: false },
        ),
        { maxItems: 64 },
      ),
    ]),
    skills: Type.Array(SkillName, { maxItems: MAX_RUN_SKILLS }),
    references: Type.Array(RunReferenceSchema, { maxItems: MAX_RUN_REFERENCES }),
  },
  { additionalProperties: false },
);
export type SpokenScope = Static<typeof SpokenScope>;

/** Only selects a local delivery phrase for a completed text result. It cannot claim a
 * side effect or contribute free-form text to the media connection. */
export const SpokenDeliverySchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal('translation'),
      language: Type.Optional(
        Type.String({
          pattern: '^[a-z]{2,3}$',
          description: 'ISO language code when it matches the confirmed translation language.',
        }),
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Enum(['rewrite', 'summary', 'list', 'comparison']) },
    { additionalProperties: false },
  ),
]);

/** The frozen source and destination of a step. Its task run holds the resolved arguments and receipt. */
export const SpokenCommandStepSchema = Type.Object(
  {
    commandId: Identifier,
    scope: SpokenScope,
    name: Type.String({ minLength: 1, maxLength: 120 }),
    revision: Type.Integer({ minimum: 1 }),
    planId: Identifier,
    index: Type.Integer({ minimum: 0, maximum: 7 }),
    source: Type.Enum(['utterance', 'previous', 'result', 'excerpt', 'none']),
    sourceRunId: Identifier,
    sourceCallId: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    /** This last command explicitly returns its text to the calling agent. */
    continueWithAgent: Type.Optional(Type.Literal(true)),
    output: CommandOutputSchema,
    delivery: Type.Optional(SpokenDeliverySchema),
    plugin: Type.Optional(SpokenPluginSchema),
    receipt: Type.Optional(SpokenReceiptSchema),
    halt: Type.Optional(SpokenHaltSchema),
  },
  { additionalProperties: false },
);
export type SpokenCommandStep = Static<typeof SpokenCommandStepSchema>;

/** A terminal handoff back to the original task. This is neither another saved
 * command nor a new utterance. It cannot enqueue more commands of its own. */
export const SpokenContinuationSchema = Type.Object(
  {
    planId: Identifier,
    index: Type.Integer({ minimum: 1, maximum: 8 }),
    sourceRunId: Identifier,
    scope: SpokenScope,
    halt: Type.Optional(SpokenHaltSchema),
  },
  { additionalProperties: false },
);
export type SpokenContinuation = Static<typeof SpokenContinuationSchema>;

export const SPOKEN_AGENT_NAME = 'Atd Agent';
/** Stable identity of the local transcript marker, including after a reopen. */
export function spokenAgentMarkerId(runId: string) {
  return `voice-agent:${runId}`;
}

/** True when a spoken command step dispatches through the plugin host rather than prompting a model. */
export function isPluginDispatchRun(
  run: { voiceStep?: { plugin?: Pick<SpokenPlugin, 'dispatch'> } } | null | undefined,
): boolean {
  return Boolean(run?.voiceStep?.plugin && run.voiceStep.plugin.dispatch !== 'prompt');
}

/** A single-use navigation for the live call or the original foreground task that approved it. */
export const SpokenOpenSchema = Type.Object(
  {
    operationId: OperationId,
    pluginRevision: PluginRevisionSchema,
    commandId: Identifier,
    revision: Type.Integer({ minimum: 1 }),
    pluginId: Type.String({ minLength: 1, maxLength: 128 }),
    dispatch: Type.Enum(['view', 'surface']),
    destination: Type.String({ minLength: 1, maxLength: 128 }),
    text: Type.String({ maxLength: 100000 }),
  },
  { additionalProperties: false },
);
export type SpokenOpen = Static<typeof SpokenOpenSchema>;

/** The trusted renderer must claim an outstanding navigation before reporting its outcome. */
export const VoiceNavigationSchema = Type.Object(
  {
    operationId: OperationId,
    sessionId: Identifier,
    turnId: Identifier,
    state: Type.Enum(['claim', 'shown', 'closed', 'failed']),
  },
  { additionalProperties: false },
);
export type VoiceNavigation = Static<typeof VoiceNavigationSchema>;

/** A command's model, memory and tools apply to that step alone. A subsequent conversation
 * resumes the calling agent even after hangup or when the person switches to typing. */
export function conversationDefaults<
  T extends {
    id: string;
    voice?: SpokenTurn;
    voiceStep?: SpokenCommandStep;
    voiceContinuation?: SpokenContinuation;
  },
>(runs: readonly T[]): T | undefined {
  const last = runs.at(-1);
  const source = last?.voiceStep ?? last?.voiceContinuation;
  if (!source || last?.voice?.kind !== 'call') return last;
  const planId = source.planId;
  const parent = runs.find((item) => item.id === planId);
  return parent?.voice?.kind === 'call' &&
    !parent.voiceStep &&
    !parent.voiceContinuation &&
    parent.voice.sessionId === last.voice.sessionId &&
    parent.voice.turnId === last.voice.turnId
    ? parent
    : last;
}
