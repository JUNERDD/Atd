import assert from 'node:assert/strict';
import { mkdtempSync, openSync, closeSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readWindowsOutput } from '../dist/node/windows-spool.js';

const MiB = 1024 * 1024;

test('The output quota measures the unread backlog and reclaims only consumed extents', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'atd-spool-reader-'));
  const file = path.join(directory, 'stdout');
  const writer = openSync(file, 'ax');
  const ranges = [];
  const reader = readWindowsOutput(file, (from, through) => ranges.push([from, through]));
  t.after(() => {
    reader.close();
    closeSync(writer);
    rmSync(directory, { recursive: true, force: true });
  });
  const step = Buffer.alloc(MiB, 1);
  let count = 0;
  for (let index = 0; index < 35; index += 1) {
    assert.equal(writeSync(writer, step), step.length);
    reader.read((chunk) => {
      count += chunk.length;
      assert.equal(chunk[0], 1);
      return true;
    }, step.length);
  }
  assert.equal(count, 35 * MiB);
  assert.deepEqual(
    ranges,
    [
      [0, 8],
      [8, 16],
      [16, 24],
      [24, 32],
    ].map(([from, through]) => [from * MiB, through * MiB]),
  );

  for (let index = 0; index < 33; index += 1) writeSync(writer, step);
  assert.throws(() => reader.read(() => true, step.length), /32 MiB unread output limit/);
});
