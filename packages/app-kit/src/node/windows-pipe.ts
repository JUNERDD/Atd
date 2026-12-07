import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import type { Serializable } from 'node:child_process';
import { MAX_IPC_MESSAGE_BYTES } from '@atd/agent-contracts';
import { readJsonFrames } from '../../runtime/ipc-frames.mjs';

const NONCE_BYTES = 32;
const OUTBOUND_BYTES = 2 * MAX_IPC_MESSAGE_BYTES;
const MAX_PENDING_MESSAGES = 128;
const PIPE_NAME = /^\\\\\.\\pipe\\Atd\.Sandbox\.[0-9a-f-]+$/i;

export interface WindowsPipe {
  drainAndClose: (done: () => void) => void;
}

export interface WindowsPipeQueue {
  send: (message: Serializable) => boolean;
  attach: (socket: Socket) => void;
}

export function windowsPipeQueue(): WindowsPipeQueue {
  const pending: Buffer[] = [];
  let pendingBytes = 0;
  let socket: Socket | undefined;
  return {
    send(message) {
      const wire = Buffer.from(`${JSON.stringify(message)}\n`);
      if (wire.length - 1 > MAX_IPC_MESSAGE_BYTES) return false;
      if (socket !== undefined) {
        if (socket.destroyed || socket.writableLength + wire.length > OUTBOUND_BYTES) return false;
        socket.write(wire);
        return true;
      }
      if (pending.length >= MAX_PENDING_MESSAGES || pendingBytes + wire.length > OUTBOUND_BYTES)
        return false;
      pending.push(wire);
      pendingBytes += wire.length;
      return true;
    },
    attach(authenticated) {
      socket = authenticated;
      for (const wire of pending) socket.write(wire);
      pending.length = 0;
      pendingBytes = 0;
    },
  };
}

function proof(key: Buffer, direction: 'hello1' | 'client' | 'server', nonces: Buffer): Buffer {
  return createHmac('sha256', key).update(direction).update(nonces).digest();
}

/** The native helper's pipe is authenticated before any runtime messages can pass. */
export function openWindowsPipe(
  name: string,
  key: Buffer,
  queue: WindowsPipeQueue,
  onMessage: (message: unknown) => void,
  onError: (error: Error) => void,
): WindowsPipe {
  if (!PIPE_NAME.test(name)) throw new Error('The sandbox helper reported an invalid pipe name.');
  return authenticateWindowsPipe(connect(name), key, queue, onMessage, onError);
}

export function authenticateWindowsPipe(
  socket: Socket,
  key: Buffer,
  queue: WindowsPipeQueue,
  onMessage: (message: unknown) => void,
  onError: (error: Error) => void,
): WindowsPipe {
  const read = readJsonFrames(MAX_IPC_MESSAGE_BYTES, onMessage);
  let input: Buffer = Buffer.alloc(0);
  let nonces: Buffer | undefined;
  let authenticated = false;
  const deadline = setTimeout(
    () => socket.destroy(new Error('The sandbox IPC handshake timed out.')),
    10_000,
  ).unref();
  socket.once('close', () => clearTimeout(deadline));

  socket.on('error', onError);
  socket.on('data', (data: Buffer) => {
    let frames = data;
    if (!authenticated) {
      input = Buffer.concat([input, data]);
      const needed = nonces === undefined ? 2 * NONCE_BYTES : NONCE_BYTES;
      if (input.length < needed) return;
      const packet = input.subarray(0, NONCE_BYTES);
      if (nonces === undefined) {
        // Verify the capsule owner before the first client byte is written to a Windows pipe.
        if (
          input.length !== needed ||
          !timingSafeEqual(input.subarray(NONCE_BYTES), proof(key, 'hello1', packet))
        ) {
          socket.destroy(new Error('The sandbox helper pipe could not be authenticated.'));
          return;
        }
        input = Buffer.alloc(0);
        nonces = Buffer.concat([packet, randomBytes(NONCE_BYTES)]);
        socket.write(Buffer.concat([nonces.subarray(NONCE_BYTES), proof(key, 'client', nonces)]));
        return;
      }
      input = input.subarray(NONCE_BYTES);
      if (!timingSafeEqual(packet, proof(key, 'server', nonces))) {
        socket.destroy(new Error('The sandbox helper pipe could not be authenticated.'));
        return;
      }
      authenticated = true;
      clearTimeout(deadline);
      queue.attach(socket);
      frames = input;
      input = Buffer.alloc(0);
    }
    try {
      read(frames);
    } catch (error) {
      socket.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  });

  const drainAndClose = (done: () => void) => {
    if (socket.closed) {
      done();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      socket.off('close', finish);
      done();
    };
    const timer = setTimeout(() => {
      socket.destroy();
      finish();
    }, 1000);
    socket.once('close', finish);
  };
  return { drainAndClose };
}
