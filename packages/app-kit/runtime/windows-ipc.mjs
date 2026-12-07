// @ts-check
import { Socket } from 'node:net';
import { readJsonFrames } from './ipc-frames.mjs';

const MAX_BYTES = 4 * 1024 * 1024;
const fd = process.env.ATD_SANDBOX_IPC_FD;
delete process.env.ATD_SANDBOX_IPC_FD;
if (fd !== '3') throw new Error('The sandbox helper did not provide the runtime IPC handle.');

const socket = new Socket({ fd: 3, readable: true, writable: true });
// A shutdown queued during launch must wait for the bootstrap's first message listener.
socket.pause();
const begin = (/** @type {string | symbol} */ event) => {
  if (event !== 'message') return;
  process.off('newListener', begin);
  queueMicrotask(() => socket.resume());
};
process.on('newListener', begin);
process.connected = true;
process.disconnect = () => {
  socket.end();
};

/**
 * Adapts the callback positions used by Node's JSON IPC. Handle passing is outside this transport.
 * @param {unknown} message
 * @param {unknown} [handleOrCallback]
 * @param {unknown} [optionsOrCallback]
 * @param {(error: Error | null) => void} [callback]
 */
process.send = (message, handleOrCallback, optionsOrCallback, callback) => {
  const done =
    typeof handleOrCallback === 'function'
      ? handleOrCallback
      : typeof optionsOrCallback === 'function'
        ? optionsOrCallback
        : callback;
  const wire = JSON.stringify(message);
  if (!process.connected || Buffer.byteLength(wire) > MAX_BYTES) {
    done?.(new Error('The sandbox IPC message cannot be sent.'));
    return false;
  }
  return socket.write(`${wire}\n`, (error) => done?.(error ?? null));
};

const read = readJsonFrames(MAX_BYTES, (message) => process.emit('message', message, undefined));
socket.on('data', (chunk) => {
  try {
    read(chunk);
  } catch (error) {
    socket.destroy(error instanceof Error ? error : new Error(String(error)));
  }
});
socket.on('error', (error) => console.error(error.message));
socket.once('close', () => {
  process.connected = false;
  process.emit('disconnect');
});
