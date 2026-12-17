import { Type } from 'typebox';
import { NativeFileRefSchema } from './file-calls.ts';
import { Empty, MAX_CAPTURE_LENGTH, MAX_NATIVE_TEXT_LENGTH, Text } from './primitives.ts';

const closed = { additionalProperties: false };
const id = Type.String({ minLength: 1, maxLength: 128 });
const index = Type.Integer({ minimum: 0 });
const positive = Type.Integer({ minimum: 1 });
const unit = Type.Number({ minimum: 0, maximum: 1 });
const owner = { sessionId: id, turnId: id };
const eventOwner = { ...owner, seq: index };
const callOwner = { ...owner, taskId: Type.Optional(id), runId: Type.Optional(id) };
const requestBinding = { ...owner, taskId: id, runId: id, requestId: id, revision: positive };
const resultPage = {
  ...owner,
  taskId: Type.Optional(id),
  runId: id,
  page: index,
  total: positive,
  title: Text(512),
  body: Text(MAX_NATIVE_TEXT_LENGTH),
};
const frameOwner = Type.Object({ ...owner, operationId: id, frameId: id }, closed);
const task = {
  taskId: Type.Optional(id),
  expectedRunId: Type.Optional(id),
  requestId: Type.Optional(id),
};
const trialDirection = Type.Union([
  Type.Literal('input'),
  Type.Literal('output'),
  Type.Literal('duplex'),
]);

export const VoicePhaseSchema = Type.Union([
  Type.Literal('preparing'),
  Type.Literal('listening'),
  Type.Literal('paused'),
  Type.Literal('finalizing'),
  Type.Literal('waiting'),
  Type.Literal('speaking'),
  Type.Literal('ready'),
]);

export const VoiceActionSchema = Type.Union([
  Type.Literal('previous'),
  Type.Literal('next'),
  Type.Literal('approve'),
  Type.Literal('deny'),
  Type.Literal('open'),
  Type.Literal('expand'),
  Type.Literal('collapse'),
]);

/** The reviewed crop has no reusable attachment ID until the user sends it. */
export const VoiceFrameSchema = Type.Object(
  {
    id,
    jpegBase64: Type.String({ minLength: 1, maxLength: 4 * Math.ceil(1048576 / 3) }),
    x: unit,
    y: unit,
    capturedAt: Text(64),
  },
  closed,
);

/** Audio, destinations and credentials never cross the renderer bridge. */
export const NativeVoiceCalls = {
  'voice.start': {
    params: Type.Union([
      Type.Object(
        {
          kind: Type.Literal('composer'),
          draftKey: Text(512),
          editorGeneration: index,
          version: index,
          from: index,
          to: index,
        },
        closed,
      ),
      Type.Object({ kind: Type.Literal('panelAsk'), ...task }, closed),
      Type.Object(
        { kind: Type.Literal('call'), ...task, mini: Type.Optional(Type.Boolean()) },
        closed,
      ),
      Type.Object(
        {
          kind: Type.Literal('trial'),
          direction: trialDirection,
          connectionId: Type.Optional(id),
          configRevision: Type.Optional(index),
          profileId: Type.Optional(id),
        },
        closed,
      ),
    ]),
    result: Type.Object(owner, closed),
  },
  'voice.control': {
    params: Type.Object(
      {
        ...owner,
        action: Type.Union([
          Type.Literal('finish'),
          Type.Literal('cancel'),
          Type.Literal('pause'),
          Type.Literal('resume'),
          Type.Literal('end'),
          Type.Literal('collapse'),
          Type.Literal('expand'),
          Type.Literal('mute'),
          Type.Literal('unmute'),
          Type.Literal('speakerOn'),
          Type.Literal('speakerOff'),
          Type.Literal('interrupt'),
          Type.Literal('delivered'),
          Type.Literal('share'),
          Type.Literal('stopSharing'),
        ]),
      },
      closed,
    ),
    result: Empty,
  },
  'voice.capabilities': {
    params: Empty,
    result: Type.Object(
      {
        device: Text(512),
        microphone: Type.Boolean(),
        speech: Type.Boolean(),
        installed: Type.Boolean(),
        language: Text(128),
        engine: Type.Union([
          Type.Literal('analyzer'),
          Type.Literal('recognizer'),
          Type.Literal('unavailable'),
        ]),
        assets: Type.Union([
          Type.Literal('installed'),
          Type.Literal('missing'),
          Type.Literal('downloading'),
          Type.Literal('unsupported'),
          Type.Literal('unknown'),
        ]),
      },
      closed,
    ),
  },
  'voice.install': {
    params: Type.Object({ language: id }, closed),
    result: Type.Object({ started: Type.Boolean() }, closed),
  },
  'voice.transform': {
    params: Type.Object(
      {
        text: Type.String({ minLength: 1, maxLength: 16384 }),
        style: Type.Union([Type.Literal('clean'), Type.Literal('translate')]),
        language: Type.String({ pattern: '^[a-zA-Z0-9-]{1,64}$' }),
      },
      closed,
    ),
    result: Type.Object({ text: Text(16384) }, closed),
  },
  'voice.revoke': { params: Type.Object({ connectionId: id }, closed), result: Empty },
  'voice.brief': {
    params: Type.Object(
      {
        sessionId: id,
        taskId: id,
        runId: id,
        kind: Type.Union([
          Type.Literal('delivered'),
          Type.Literal('copied'),
          Type.Literal('written'),
        ]),
      },
      closed,
    ),
    result: Empty,
  },
  'voice.stopBrief': { params: Empty, result: Empty },
  'voice.confirmFrame': {
    params: frameOwner,
    result: Type.Object({ file: NativeFileRefSchema }, closed),
  },
  'voice.discardFrame': { params: frameOwner, result: Empty },
};

export const NativeVoicePosts = {
  /** The panel host's voice listeners are ready for Mini Panel call entry. */
  'voice.ready': Empty,
  'voice.call': Type.Union([
    Type.Object({ kind: Type.Literal('working'), ...callOwner }, closed),
    Type.Object({ kind: Type.Literal('ready'), ...callOwner }, closed),
    Type.Object(
      { kind: Type.Literal('answer'), ...resultPage, brief: Type.Optional(Text(512)) },
      closed,
    ),
    Type.Object({ kind: Type.Literal('receipt'), ...resultPage }, closed),
    Type.Object(
      {
        kind: Type.Literal('approval'),
        ...requestBinding,
        title: Text(512),
        body: Text(MAX_NATIVE_TEXT_LENGTH),
      },
      closed,
    ),
    Type.Object(
      {
        kind: Type.Literal('draft'),
        ...requestBinding,
        title: Text(512),
        body: Text(MAX_NATIVE_TEXT_LENGTH),
      },
      closed,
    ),
    Type.Object(
      {
        kind: Type.Literal('question'),
        ...requestBinding,
        title: Text(512),
        body: Text(MAX_NATIVE_TEXT_LENGTH),
        brief: Text(512),
      },
      closed,
    ),
    Type.Object({ kind: Type.Literal('retryDecision'), ...requestBinding }, closed),
  ]),
};

export const NativeVoiceEvents = {
  'voice.incoming': Type.Object(
    {
      files: Type.Optional(Type.Array(NativeFileRefSchema, { maxItems: 10 })),
      context: Type.Optional(Text(MAX_CAPTURE_LENGTH)),
    },
    closed,
  ),
  'voice.automation': Type.Object({ steps: Text(MAX_CAPTURE_LENGTH) }, closed),
  'voice.event': Type.Union([
    Type.Object(
      {
        kind: Type.Literal('phase'),
        ...eventOwner,
        phase: VoicePhaseSchema,
        muted: Type.Boolean(),
        speaker: Type.Boolean(),
        collapsed: Type.Boolean(),
        manual: Type.Boolean(),
        sharing: Type.Boolean(),
        shareArea: Type.Optional(Text(64)),
        // Complete seconds of accepted input, excluding time spent paused or requesting access.
        capturedSeconds: Type.Optional(index),
        text: Type.Optional(Text(MAX_CAPTURE_LENGTH)),
      },
      closed,
    ),
    Type.Object(
      {
        kind: Type.Literal('level'),
        ...eventOwner,
        level: unit,
        capturedSeconds: Type.Optional(index),
      },
      closed,
    ),
    Type.Object(
      {
        kind: Type.Literal('preview'),
        ...eventOwner,
        phase: VoicePhaseSchema,
        text: Text(MAX_CAPTURE_LENGTH),
        capturedSeconds: Type.Optional(index),
      },
      closed,
    ),
    Type.Object(
      {
        kind: Type.Literal('final'),
        ...eventOwner,
        phase: VoicePhaseSchema,
        text: Text(MAX_CAPTURE_LENGTH),
        original: Type.Optional(Text(MAX_CAPTURE_LENGTH)),
        operationId: id,
        review: Type.Boolean(),
        capturedSeconds: Type.Optional(index),
      },
      closed,
    ),
    Type.Object(
      { kind: Type.Literal('error'), ...eventOwner, text: Text(MAX_CAPTURE_LENGTH) },
      closed,
    ),
    Type.Object({ kind: Type.Literal('closed'), ...eventOwner }, closed),
    Type.Object(
      { kind: Type.Literal('playback'), ...eventOwner, text: Text(MAX_CAPTURE_LENGTH) },
      closed,
    ),
    Type.Object(
      {
        kind: Type.Literal('action'),
        ...eventOwner,
        action: VoiceActionSchema,
        taskId: Type.Optional(id),
        runId: Type.Optional(id),
        requestId: Type.Optional(id),
        revision: Type.Optional(positive),
      },
      closed,
    ),
    Type.Object(
      {
        kind: Type.Literal('frame'),
        ...eventOwner,
        operationId: id,
        sharing: Type.Boolean(),
        shareArea: Type.Optional(Text(64)),
        frame: Type.Optional(VoiceFrameSchema),
      },
      closed,
    ),
  ]),
};
