import { Type, type Static } from 'typebox';
import { Identifier, OperationId } from './identifiers.js';
export const VoiceFaultCodeSchema = Type.Enum([
  'permission',
  'unavailable',
  'credential',
  'entitlement',
  'region',
  'unsupported',
  'busy',
  'network',
  'rateLimit',
  'timeout',
  'invalidResponse',
  'empty',
  'partial',
  'cancelled',
  'quota',
  'format',
  'model',
]);
export type VoiceFaultCode = Static<typeof VoiceFaultCodeSchema>;

// Shell-only control frames. The page bridge deliberately has no audio or endpoint parameter.
const strict = { additionalProperties: false };
const scope = {
  direction: Type.Enum(['input', 'output', 'transform', 'duplex']),
  purpose: Type.Enum(['use', 'trial', 'call']),
};
const reference = {
  connectionId: Identifier,
  configRevision: Type.Integer({ minimum: 1 }),
  profileId: Identifier,
};
export const VoiceLanguageSchema = Type.String({
  pattern: '^(system|auto|[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*)$',
  maxLength: 64,
});
const resolvedPreferences = {
  language: VoiceLanguageSchema,
  feedback: Type.Enum(['off', 'important']),
  commandBrief: Type.Boolean(),
  selection: Type.Enum(['off', 'preview']),
  askSend: Type.Enum(['review', 'onRelease']),
};

export const ResolveVoiceRequestSchema = Type.Union([
  Type.Object(
    {
      purpose: Type.Literal('preferences'),
      direction: Type.Optional(scope.direction),
    },
    strict,
  ),
  Type.Object(
    {
      ...scope,
      ...Type.Partial(Type.Object(reference)).properties,
    },
    strict,
  ),
]);
export type ResolveVoiceRequest = Static<typeof ResolveVoiceRequestSchema>;
export const ResolveVoiceResponseSchema = Type.Union([
  Type.Object({ ...resolvedPreferences, system: Type.Literal(true) }, strict),
  Type.Object(
    {
      ...resolvedPreferences,
      ...reference,
      host: Type.String({ minLength: 1, maxLength: 512 }),
      model: Type.String({ minLength: 1, maxLength: 256 }),
      capability: Type.Enum([
        'liveSTT',
        'fileSTT',
        'tts',
        'generatedSpeech',
        'duplex',
        'transform',
      ]),
      shareVocabulary: Type.Boolean(),
      consented: Type.Boolean(),
      epoch: Type.Integer({ minimum: 0 }),
      system: Type.Literal(false),
    },
    strict,
  ),
]);
export type ResolveVoiceResponse = Static<typeof ResolveVoiceResponseSchema>;
export const VoiceConsentRequestSchema = Type.Union([
  Type.Object({ allowed: Type.Literal(false), connectionId: Identifier }, strict),
  Type.Object(
    {
      ...scope,
      ...reference,
      operationId: OperationId,
      allowed: Type.Boolean(),
      host: Type.String({ maxLength: 512 }),
      shareVocabulary: Type.Boolean(),
    },
    strict,
  ),
]);
export type VoiceConsentRequest = Static<typeof VoiceConsentRequestSchema>;

const seq = Type.Integer({ minimum: 1 });
const bytes = Type.Integer({ minimum: 0, maximum: 16 * 1024 * 1024 });
const identity = { turnId: Identifier, operationId: OperationId };
export const VoiceTextSchema = Type.String({ minLength: 1, maxLength: 16384 });
export const VoiceCorrectionRequestSchema = Type.Object({ text: VoiceTextSchema }, strict);
export type VoiceCorrectionRequest = Static<typeof VoiceCorrectionRequestSchema>;
export const VoiceCorrectionResponseSchema = Type.Object(
  { text: VoiceTextSchema, original: VoiceTextSchema },
  strict,
);
export type VoiceCorrectionResponse = Static<typeof VoiceCorrectionResponseSchema>;
export const VoiceOpenSchema = Type.Object(
  {
    type: Type.Literal('open'),
    seq,
    version: Type.Literal(1),
    sessionId: Identifier,
    ...identity,
    epoch: Type.Integer({ minimum: 0 }),
    ...scope,
    ...reference,
  },
  strict,
);
export type VoiceOpen = Static<typeof VoiceOpenSchema>;
export const VoiceControlFrameSchema = Type.Union([
  VoiceOpenSchema,
  Type.Object({ type: Type.Literal('turn'), seq, ...identity }, strict),
  Type.Object(
    { type: Type.Literal('interrupt'), seq, playedSamples: Type.Integer({ minimum: 0 }) },
    strict,
  ),
  Type.Object({ type: Type.Literal('finish'), seq, bytes }, strict),
  // Both speaker and call trials require native decoding and playback after done.
  Type.Object({ type: Type.Literal('played'), seq, bytes, success: Type.Boolean() }, strict),
  Type.Object({ type: Type.Literal('cancel'), seq }, strict),
  Type.Object(
    { type: Type.Literal('speak'), seq, text: Type.String({ maxLength: 16384 }) },
    strict,
  ),
  Type.Object(
    {
      type: Type.Literal('transform'),
      seq,
      text: VoiceTextSchema,
      style: Type.Enum(['clean', 'translate']),
      language: Type.String({ pattern: '^[a-zA-Z0-9-]{1,64}$' }),
    },
    strict,
  ),
]);
export type VoiceControlFrame = Static<typeof VoiceControlFrameSchema>;
/** Zero for text or an encoded output whose sample rate is read by the native file decoder. */
const audio = {
  format: Type.Enum(['pcm16', 'wav', 'mp3', 'text']),
  rate: Type.Integer({ minimum: 0 }),
};
const usage = Type.Object(
  { audioMs: Type.Number({ minimum: 0 }), tokens: Type.Integer({ minimum: 0 }) },
  strict,
);
export const VoiceResponseFrameSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal('ready'),
      seq,
      ...audio,
      channels: Type.Literal(1),
      limitMs: Type.Integer({ minimum: 0 }),
      partial: Type.Boolean(),
    },
    strict,
  ),
  Type.Object({ type: Type.Literal('audioStart'), seq, ...audio }, strict),
  // Output-only warning on a still-usable call. The following done drains this output turn.
  Type.Object(
    { type: Type.Literal('audioFault'), seq, code: Type.Enum(['partial', 'empty', 'unsupported']) },
    strict,
  ),
  Type.Object(
    { type: Type.Literal('preview'), seq, snapshot: Type.String({ maxLength: 16384 }) },
    strict,
  ),
  Type.Object(
    {
      type: Type.Literal('final'),
      seq,
      text: VoiceTextSchema,
      original: VoiceTextSchema,
      bytes,
      usage,
    },
    strict,
  ),
  Type.Object({ type: Type.Literal('done'), seq, bytes, usage }, strict),
  Type.Object({ type: Type.Literal('verified'), seq }, strict),
  Type.Object(
    { type: Type.Literal('fault'), seq, code: VoiceFaultCodeSchema, retryable: Type.Boolean() },
    strict,
  ),
]);
export type VoiceResponseFrame = Static<typeof VoiceResponseFrameSchema>;
