import { Type } from 'typebox';
import { setImmediate as drainEvents } from 'node:timers/promises';
import { parse } from '@atd/agent-contracts';
import { VoiceFault } from '../faults.js';
import { connect } from './socket.js';
import type { Input, Media } from './protocol.js';

const schema = Type.Object({
  message_type: Type.String(),
  text: Type.Optional(Type.String({ maxLength: 16384 })),
  segment_id: Type.Optional(Type.String()),
  segment_index: Type.Optional(Type.Integer({ minimum: 0 })),
  event_id: Type.Optional(Type.String()),
  config: Type.Optional(
    Type.Object({
      model_id: Type.String(),
      audio_format: Type.String(),
      sample_rate: Type.Integer(),
    }),
  ),
});

function quiet(data: Buffer) {
  for (let i = 0; i < data.length; i += 2) if (Math.abs(data.readInt16LE(i)) > 500) return false;
  return true;
}

export async function elevenInput(media: Media): Promise<Input> {
  const { url, profile, secret } = media.route;
  const address = new URL('speech-to-text/realtime', url);
  address.search = new URLSearchParams({
    model_id: profile.model,
    audio_format: 'pcm_16000',
    commit_strategy: 'manual',
    multilang_mode: 'true',
  }).toString();
  const socket = connect(media, address, { 'xi-api-key': secret });
  let tail: Buffer = Buffer.alloc(0);
  let sent = 0,
    awaiting = false,
    submitted = false,
    interim = false,
    finishing = false;
  const commits: string[] = [];
  const seen = new Map<string | number, string>();
  let started = false;
  socket.receive((raw) => {
    const {
      message_type: type,
      text,
      event_id,
      segment_id,
      segment_index,
      config,
    } = parse(schema, raw);
    if (type === 'session_started') {
      if (
        started ||
        config?.model_id !== profile.model ||
        config.audio_format !== 'pcm_16000' ||
        config.sample_rate !== 16000
      )
        throw new VoiceFault('format');
      started = true;
      socket.ready.resolve();
      return;
    }
    if (type === 'committed_transcript_with_timestamps' || type === 'keep_alive') return;
    if (type !== 'partial_transcript' && type !== 'committed_transcript') {
      media.fail({ code: type });
      return;
    }
    if (!started || typeof text !== 'string') throw new VoiceFault('invalidResponse');
    if (type === 'partial_transcript') {
      interim = !!text.trim();
      media.preview([...commits, text].join(' '));
      return;
    }
    const id = segment_index ?? segment_id ?? event_id;
    if (id !== undefined) {
      if (seen.get(id) === text) return;
      if (seen.has(id)) throw new VoiceFault('partial');
      seen.set(id, text);
    }
    if (text.trim()) commits.push(text);
    interim = false;
    if (!awaiting) sent = 0; // A server-initiated split seals a segment, never the whole operation.
    awaiting = false;
    media.preview(commits.join(' '));
    if (submitted) socket.completed.resolve('');
    else pump();
  });
  await socket.ready.promise;
  function send(data: Buffer, commit: boolean) {
    sent += data.length;
    socket.send({
      message_type: 'input_audio_chunk',
      audio_base_64: data.toString('base64'),
      sample_rate: 16000,
      commit,
    });
    if (commit) {
      sent = 0;
      awaiting = true;
    }
  }
  // Scribe does not echo a client commit ID. Keep just one outstanding commit and never let
  // unconfirmed audio grow into a second automatic server segment.
  function pump() {
    while (!awaiting && tail.length > 3200) {
      const part = tail.subarray(0, 3200);
      tail = tail.subarray(3200);
      send(part, sent >= 20 * 32000 && (quiet(part) || sent >= 29 * 32000));
    }
    if (tail.length > 64000) throw new VoiceFault('busy');
    if (!awaiting && finishing && !submitted) {
      submitted = true;
      send(tail, true);
      tail = Buffer.alloc(0);
    }
  }
  return {
    push(chunk) {
      tail = Buffer.concat([tail, chunk]);
      pump();
    },
    async finish() {
      finishing = true;
      pump();
      await socket.completed.promise;
      // Process any server split and manual acknowledgment coalesced in this read before
      // taking the final snapshot. An unsealed tail can only remain a preview.
      await drainEvents(undefined, { signal: media.signal });
      if (interim) throw new VoiceFault('partial');
      return commits.join(' ');
    },
  };
}
