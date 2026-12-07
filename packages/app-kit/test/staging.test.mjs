import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prepareStaging } from '../dist/node/index.js';
import { parseTscOutput } from '../dist/node/typecheck.js';

test('TypeScript diagnostic parsing handles CRLF and continuation lines', () => {
  const dir = path.resolve('app');
  const output = 'web/main.ts(2,3): error TS1234: First.\r\n  Detail.\r\n';
  assert.deepEqual(parseTscOutput(output, dir), [
    {
      file: path.join('web', 'main.ts'),
      line: 2,
      column: 3,
      code: 'TS1234',
      message: 'First.\nDetail.',
    },
  ]);
});

test(
  'Windows source staging checks executable extensions and PE magic',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atd-stage-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = path.join(root, 'source');
    await mkdir(path.join(source, 'web'), { recursive: true });
    await writeFile(path.join(source, 'atd-app.json'), '{}');
    await writeFile(path.join(source, 'web', 'index.html'), '<!doctype html>');
    const stage = path.join(root, 'stage');
    assert.equal((await prepareStaging(source, stage)).ok, true);
    await rm(stage, { recursive: true });
    const file = path.join(source, 'tool.CmD');
    await writeFile(file, 'not used');
    const byExtension = await prepareStaging(source, stage);
    assert.equal(byExtension.ok, false);
    assert.equal(byExtension.errors[0].code, 'executable');
    await rm(file);
    await writeFile(path.join(source, 'web', 'image.png'), Buffer.from('MZ\0\0'));
    const bySignature = await prepareStaging(source, stage);
    assert.equal(bySignature.ok, false);
    assert.equal(bySignature.errors[0].code, 'executable');
  },
);
