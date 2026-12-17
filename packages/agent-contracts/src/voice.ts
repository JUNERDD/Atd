import { Type, type Static } from 'typebox';
import { Identifier } from './identifiers.js';
import { ModelSelectionSchema } from './task.js';
import { VoiceFaultCodeSchema, VoiceLanguageSchema } from './voice-media.js';

const strict = { additionalProperties: false };
const revision = Type.Integer({ minimum: 1 });
const system = Type.Object({ kind: Type.Literal('system') }, strict);
const binding = { kind: Type.Literal('connection'), id: Identifier, configRevision: revision };
const input = Type.Object({ ...binding, capability: Type.Enum(['liveSTT', 'fileSTT']) }, strict);
const output = Type.Object(
  { ...binding, capability: Type.Enum(['tts', 'generatedSpeech']) },
  strict,
);
const call = Type.Object({ ...binding, capability: Type.Literal('duplex') }, strict);
export const VoiceSettingsSchema = Type.Object(
  {
    input: Type.Union([system, input]),
    output: Type.Union([system, output]),
    call: Type.Union([Type.Null(), call]),
    language: VoiceLanguageSchema,
    feedback: Type.Enum(['off', 'important']),
    selection: Type.Enum(['off', 'preview']),
    askSend: Type.Enum(['review', 'onRelease']),
    rewriteEnabled: Type.Boolean(),
    /** Remember the explicit model selection even while cleanup is disabled. */
    rewrite: Type.Union([ModelSelectionSchema, Type.Null()]),
    commandBrief: Type.Boolean(),
    shareVocabulary: Type.Boolean(),
  },
  strict,
);
export type VoiceSettings = Static<typeof VoiceSettingsSchema>;
export const PatchVoiceSettingsSchema = Type.Partial(VoiceSettingsSchema, strict);
export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  input: { kind: 'system' },
  output: { kind: 'system' },
  call: null,
  language: 'auto',
  feedback: 'off',
  selection: 'off',
  askSend: 'review',
  rewriteEnabled: false,
  rewrite: null,
  commandBrief: true,
  shareVocabulary: false,
};

export const VoiceProviderSchema = Type.Enum([
  'openai',
  'bailian',
  'compatible',
  'gemini',
  'deepgram',
  'elevenlabs',
]);
export type VoiceProvider = Static<typeof VoiceProviderSchema>;
export const VoiceCapabilitySchema = Type.Enum([
  'liveSTT',
  'fileSTT',
  'tts',
  'generatedSpeech',
  'duplex',
]);
export type VoiceCapability = Static<typeof VoiceCapabilitySchema>;
const modelName = Type.String({
  minLength: 1,
  maxLength: 160,
  pattern: '^[A-Za-z0-9][A-Za-z0-9._:/-]*$',
});
export const VoiceEndpointSchema = Type.Union([
  Type.Object({ kind: Type.Literal('official') }, strict),
  Type.Object(
    {
      kind: Type.Literal('bailian'),
      region: Type.Enum(['beijing', 'singapore']),
      workspace: Identifier,
    },
    strict,
  ),
  Type.Object({ kind: Type.Literal('deepgram'), region: Type.Enum(['us', 'eu']) }, strict),
  Type.Object(
    { kind: Type.Literal('compatible'), baseUrl: Type.String({ minLength: 9, maxLength: 2048 }) },
    strict,
  ),
]);
export type VoiceEndpoint = Static<typeof VoiceEndpointSchema>;
const format = Type.Enum(['pcm16', 'wav', 'mp3']);
export const VoiceProfileSchema = Type.Object(
  {
    id: Identifier,
    capability: VoiceCapabilitySchema,
    model: modelName,
    format,
    voice: Type.Optional(modelName),
  },
  strict,
);
export type VoiceProfile = Static<typeof VoiceProfileSchema>;

export const VoiceProviderDescriptionSchema = Type.Object(
  {
    provider: VoiceProviderSchema,
    profiles: Type.Array(
      Type.Object(
        {
          ...VoiceProfileSchema.properties,
          voices: Type.Array(modelName),
          languages: Type.Array(Type.String()),
          vocabulary: Type.Boolean(),
          rate: Type.Integer({ minimum: 0 }),
        },
        strict,
      ),
    ),
  },
  strict,
);
export type VoiceProviderDescription = Static<typeof VoiceProviderDescriptionSchema>;
const configuration = {
  label: Type.String({ minLength: 1, maxLength: 80, pattern: '\\S' }),
  provider: VoiceProviderSchema,
  endpoint: VoiceEndpointSchema,
  profiles: Type.Array(VoiceProfileSchema, { minItems: 1, maxItems: 5 }),
};
const replace = Type.Object(
  {
    action: Type.Literal('replace'),
    secret: Type.String({ minLength: 1, maxLength: 4096, pattern: '^[!-~]+$' }),
  },
  strict,
);
const remove = Type.Object({ action: Type.Literal('remove') }, strict);
const keep = Type.Object({ action: Type.Literal('keep') }, strict);
export const CreateVoiceConnectionRequestSchema = Type.Object(
  { ...configuration, credential: Type.Union([replace, remove]) },
  strict,
);
export type CreateVoiceConnectionRequest = Static<typeof CreateVoiceConnectionRequestSchema>;
export const UpdateVoiceConnectionRequestSchema = Type.Object(
  { ...configuration, expectedRevision: revision, credential: Type.Union([keep, replace, remove]) },
  strict,
);
export type UpdateVoiceConnectionRequest = Static<typeof UpdateVoiceConnectionRequestSchema>;
export const DeleteVoiceConnectionRequestSchema = Type.Object(
  { expectedRevision: revision },
  strict,
);
export type DeleteVoiceConnectionRequest = Static<typeof DeleteVoiceConnectionRequestSchema>;

export const VoiceConnectionSchema = Type.Object(
  {
    ...configuration,
    id: Identifier,
    revision,
    hasCredential: Type.Boolean(),
    state: Type.Array(
      Type.Object(
        {
          profileId: Identifier,
          status: Type.Enum(['unverified', 'verified', 'failed']),
          error: Type.Optional(VoiceFaultCodeSchema),
        },
        strict,
      ),
      { maxItems: 5 },
    ),
  },
  strict,
);
export type VoiceConnection = Static<typeof VoiceConnectionSchema>;
const providers = Type.Array(VoiceProviderDescriptionSchema);
export const VoiceConnectionsResponseSchema = Type.Object(
  { connections: Type.Array(VoiceConnectionSchema), providers },
  strict,
);
export type VoiceConnectionsResponse = Static<typeof VoiceConnectionsResponseSchema>;
export const VoiceCapabilitiesResponseSchema = Type.Object(
  { version: Type.Literal(1), providers },
  strict,
);
export type VoiceCapabilitiesResponse = Static<typeof VoiceCapabilitiesResponseSchema>;

const term = Type.String({ minLength: 1, maxLength: 64 });
const entries = Type.Array(
  Type.Object({ term, aliases: Type.Array(term, { maxItems: 16 }) }, strict),
  { maxItems: 256 },
);
const vocabularyRevision = Type.Integer({ minimum: 0 });
export const VoiceVocabularySchema = Type.Object({ revision: vocabularyRevision, entries }, strict);
export type VoiceVocabulary = Static<typeof VoiceVocabularySchema>;
export const UpdateVoiceVocabularyRequestSchema = Type.Object(
  { expectedRevision: vocabularyRevision, entries },
  strict,
);
export type UpdateVoiceVocabularyRequest = Static<typeof UpdateVoiceVocabularyRequestSchema>;
export * from './voice-media.js';
