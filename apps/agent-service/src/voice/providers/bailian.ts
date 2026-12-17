import { randomUUID } from 'node:crypto';
import { parse } from '@atd/agent-contracts';
import { Type } from 'typebox';
import { VoiceFault } from '../faults.js';
import type { Input, Media } from './protocol.js';
import { connect } from './socket.js';

const eventSchema = Type.Object({
  header: Type.Object({
    task_id: Type.String(),
    event: Type.String(),
    error_code: Type.Optional(Type.String()),
  }),
  payload: Type.Optional(
    Type.Object({
      output: Type.Optional(
        Type.Object({
          sentence: Type.Optional(Type.Unknown()),
        }),
      ),
      usage: Type.Optional(
        Type.Object({ total_tokens: Type.Optional(Type.Integer({ minimum: 0 })) }),
      ),
    }),
  ),
});

// CosyVoice's zero-based sentence.index marks audio events, never ASR segments.
const speechEvent = Type.Object({
  type: Type.Enum(['sentence-begin', 'sentence-synthesis', 'sentence-end']),
  sentence: Type.Object({ index: Type.Integer({ minimum: 0 }) }),
});
const transcription = Type.Object({
  sentence_id: Type.Integer({ minimum: 0 }),
  sentence_end: Type.Optional(Type.Boolean()),
  text: Type.Optional(Type.String({ maxLength: 16384 })),
  heartbeat: Type.Optional(Type.Boolean()),
});

async function start(media: Media, speech: boolean) {
  const { secret, url, profile, rate } = media.route;
  const socket = connect(media, new URL(url), { Authorization: 'Bearer ' + secret });
  const task_id = randomUUID();
  const command = (action: string, payload: object) =>
    socket.send({ header: { action, task_id, streaming: 'duplex' }, payload });
  const segments = new Map<number, { text: string; final: boolean }>();
  const transcript = () =>
    [...segments]
      .sort(([a], [b]) => a - b)
      .map(([, part]) => part.text)
      .join('');
  let started = false,
    finishing = false;
  socket.onOpen(() =>
    command('run-task', {
      task_group: 'audio',
      task: speech ? 'tts' : 'asr',
      function: speech ? 'SpeechSynthesizer' : 'recognition',
      model: profile.model,
      parameters: {
        format: 'pcm',
        sample_rate: rate,
        ...(speech ? { text_type: 'PlainText', voice: profile.voice } : {}),
      },
      input: {},
    }),
  );
  socket.receive(
    (raw) => {
      const { header, payload } = parse(eventSchema, raw);
      if (header.task_id !== task_id) throw new VoiceFault('invalidResponse');
      switch (header.event) {
        case 'task-started':
          if (started) throw new VoiceFault('invalidResponse');
          started = true;
          socket.ready.resolve();
          break;
        case 'result-generated': {
          if (!started) throw new VoiceFault('invalidResponse');
          if (speech) {
            parse(speechEvent, payload?.output);
            return;
          }
          const sentence = parse(transcription, payload?.output?.sentence);
          if (sentence.heartbeat) return;
          if (typeof sentence.text !== 'string' || !sentence.sentence_id)
            throw new VoiceFault('invalidResponse');
          segments.set(sentence.sentence_id, {
            text: sentence.text,
            final: sentence.sentence_end === true,
          });
          media.preview(transcript());
          break;
        }
        case 'task-finished':
          if (!finishing || [...segments.values()].some((s) => !s.final))
            throw new VoiceFault('partial');
          if (payload?.usage?.total_tokens) media.usage(payload.usage.total_tokens);
          socket.completed.resolve(transcript());
          break;
        case 'task-failed':
          media.fail({ code: header.error_code });
          break;
        default:
          throw new VoiceFault('invalidResponse');
      }
    },
    speech
      ? (chunk) => {
          if (!started) throw new VoiceFault('invalidResponse');
          media.audio(chunk);
        }
      : undefined,
  );
  await socket.ready.promise;
  return {
    push: socket.send,
    finish(text?: string) {
      if (text) command('continue-task', { input: { text } });
      finishing = true;
      command('finish-task', { input: {} });
      return socket.completed.promise;
    },
  };
}

export function bailianInput(media: Media): Promise<Input> {
  return start(media, false);
}
export async function bailianSpeech(media: Media, text: string) {
  const socket = await start(media, true);
  await socket.finish(text);
}
