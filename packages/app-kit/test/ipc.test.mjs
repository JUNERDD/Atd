import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { Duplex } from 'node:stream';
import { test } from 'node:test';
import { readJsonFrames } from '../runtime/ipc-frames.mjs';
import { authenticateWindowsPipe, windowsPipeQueue } from '../dist/node/windows-pipe.js';

test(
  'The inherited-handle IPC adapter round-trips fragmented Unicode frames',
  {
    skip: process.platform === 'win32',
    timeout: 10_000,
  },
  async (t) => {
    const bootstrap = new URL('../runtime/windows-ipc.mjs', import.meta.url).href;
    const fixture = `
    process.on('message', (message) => {
      process.send({ replied: message }, () => process.disconnect());
    });
  `;
    // Only the POSIX test uses libuv to manufacture an inherited local socket. The Windows
    // smoke opens the native helper's independently created and authenticated Named Pipe.
    const node = spawn(process.execPath, ['--import', bootstrap, '--eval', fixture], {
      env: { ATD_SANDBOX_IPC_FD: '3' },
      stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
    });
    t.after(() => node.kill('SIGKILL'));
    const childExit = once(node, 'exit');
    const input = 'a🌏中'.repeat(150_000);
    const body = Buffer.from(JSON.stringify(input) + '\n');
    const channel = node.stdio[3];
    const received = [];
    channel.on('data', (chunk) => received.push(chunk));
    channel.write(body.subarray(0, 5));
    channel.write(body.subarray(5, 11));
    channel.write(body.subarray(11));
    assert.deepEqual(await childExit, [0, null]);
    assert.deepEqual(JSON.parse(Buffer.concat(received).toString('utf8')), { replied: input });
  },
);

test('The IPC parser rejects an incomplete frame at the byte limit', () => {
  const messages = [];
  const read = readJsonFrames(32, (message) => messages.push(message));
  read(Buffer.from('0\ntrue\n'));
  assert.deepEqual(messages, [0, true]);
  read(Buffer.alloc(32, 65));
  assert.throws(() => read(Buffer.from('A')), /IPC message exceeds/);
});

test('IPC messages queued before authentication retain their order within fixed bounds', () => {
  const queue = windowsPipeQueue();
  for (let i = 0; i < 128; i += 1) assert.equal(queue.send({ i }), true);
  assert.equal(queue.send({ t: 'ignored-over-capacity' }), false);
  const received = [];
  queue.attach({
    destroyed: false,
    writableLength: 0,
    write: (wire) => received.push(JSON.parse(wire.toString('utf8'))),
  });
  assert.deepEqual(
    received,
    Array.from({ length: 128 }, (_, i) => ({ i })),
  );
  assert.equal(queue.send({ t: 'shutdown' }), true);
  assert.deepEqual(received.at(-1), { t: 'shutdown' });
});

function simulatedGuardian(validProof, validHello = true) {
  const key = Buffer.alloc(32, 17);
  const challenge = Buffer.alloc(32, 33);
  const received = [];
  const socket = new Duplex({
    read() {},
    write(request, _encoding, complete) {
      received.push(request);
      if (received.length === 1) {
        const nonce = request.subarray(0, 32);
        const proof = (direction) =>
          createHmac('sha256', key).update(direction).update(challenge).update(nonce).digest();
        assert.deepEqual(request.subarray(32), proof('client'));
        const response = validProof ? proof('server') : Buffer.alloc(32);
        this.push(Buffer.concat([response, Buffer.from('{"t":"ready"}\n')]));
      }
      complete();
    },
  });
  const ready = new Promise((resolve, reject) => {
    const queue = windowsPipeQueue();
    queue.send({ t: 'shutdown' });
    authenticateWindowsPipe(socket, key, queue, resolve, reject);
  });
  socket.push(challenge.subarray(0, 10));
  socket.push(challenge.subarray(10));
  socket.push(
    validHello
      ? createHmac('sha256', key).update('hello1').update(challenge).digest()
      : Buffer.alloc(32),
  );
  return { ready, received, socket };
}

test('A valid guardian proof releases queued messages and delivers the worker frame', async () => {
  const { ready, received, socket } = simulatedGuardian(true);
  try {
    assert.deepEqual(await ready, { t: 'ready' });
    assert.equal(received[1].toString('utf8'), '{"t":"shutdown"}\n');
  } finally {
    socket.destroy();
  }
});

test('An invalid guardian proof withholds outgoing messages and refuses incoming frames', async () => {
  const { ready, received, socket } = simulatedGuardian(false);
  try {
    await assert.rejects(ready, /could not be authenticated/);
    assert.equal(received.length, 1);
  } finally {
    socket.destroy();
  }
});

test('The client writes zero bytes before authenticating the guardian greeting', async () => {
  const { ready, received, socket } = simulatedGuardian(true, false);
  try {
    await assert.rejects(ready, /could not be authenticated/);
    assert.equal(received.length, 0);
  } finally {
    socket.destroy();
  }
});
