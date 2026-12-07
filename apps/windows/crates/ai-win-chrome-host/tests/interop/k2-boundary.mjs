import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ChunkJoiner,
  decodeShellMessage,
} from '../../../../../chrome-extension/src/background/frames.ts';

const root = fileURLToPath(new URL('../../../../../../', import.meta.url));
const limit = 32 * 1024 * 1024;
const nativeLimit = 1_048_576;

async function run(over, consume) {
  const child = spawn(
    'cargo',
    [
      'run',
      '--quiet',
      '--locked',
      '--offline',
      '-p',
      'ai-win-chrome-host',
      '--example',
      'k2_wire_fixture',
      '--',
      over ? 'over' : 'at',
    ],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const completion = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (data) => (stderr += data));
  let pending = Buffer.alloc(0);
  for await (const chunk of child.stdout) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = pending.readUInt32LE(0);
      assert(length > 0 && length <= nativeLimit);
      if (pending.length < length + 4) break;
      consume(
        JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(pending.subarray(4, length + 4)),
        ),
      );
      pending = pending.subarray(length + 4);
    }
  }
  assert.equal(pending.length, 0, 'complete length-prefixed frames');
  assert.deepEqual(await completion, [0, null], stderr);
}

test('Rust K2 native frames reassemble at the extension’s exact UTF-16 boundary', async () => {
  const valid = new ChunkJoiner();
  const diagnostics = [];
  const above = new ChunkJoiner((record) => diagnostics.push(record.code));
  let count = 0;
  let joined;
  await run(false, (message) => {
    count += 1;
    assert.equal(message.t, 'chunk');
    const decoded = decodeShellMessage(message, valid);
    if (decoded !== undefined) {
      assert.equal(joined, undefined);
      joined = decoded;
    }
    assert.equal(
      decodeShellMessage(message.last ? { ...message, data: message.data + 'a' } : message, above),
      undefined,
    );
  });
  assert(count > 1);
  assert.equal(joined?.t, 'cdp');
  assert.equal(joined.conn, 'native-fixture');
  assert(joined.msg.endsWith('\\é🦉'));
  assert.equal(JSON.stringify(joined).length, limit);
  assert.deepEqual(diagnostics, ['chunk_oversize']);
  await run(true, () => assert.fail('the Rust sender published an over-limit partial group'));
});
