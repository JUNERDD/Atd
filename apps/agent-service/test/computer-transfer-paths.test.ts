import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { ActionResult } from '@atd/agent-contracts';
import type { CallContext } from '../dist/computer/call-context.js';
import { isLocalAbsolutePath } from '../dist/computer/resource-path.js';
import { importDownloads, runDownloadDir } from '../dist/computer/transfers.js';
import { uploadFiles } from '../dist/computer/worker/inputs.js';
import { downloadsInput, uploadInput } from '../dist/computer/worker/schemas.js';

test('wire paths are interpreted only when fully qualified on the receiving host', () => {
  for (const value of [
    'rel/file',
    'C:file',
    '/posix/file',
    '\\only-root',
    '\\\\server',
    'C:\\foo:stream',
  ])
    assert.equal(isLocalAbsolutePath(value, 'win32'), false, value);
  for (const value of ['C:\\dir\\file', 'c:/dir/file', '\\\\server\\share\\file'])
    assert.equal(isLocalAbsolutePath(value, 'win32'), true, value);
  for (const value of ['/tmp/file', 'C:\\dir\\file', '\\\\server\\share\\file']) {
    assert.equal(uploadInput.paths.safeParse([value]).success, true);
    assert.equal(downloadsInput.downloadDir.safeParse(value).success, true);
  }
  for (const value of ['C:/dir/file', '\\\\server\\share\\name', '//server/share/file', 'relative'])
    assert.equal(isLocalAbsolutePath(value, 'darwin'), false, value);
  assert.ok(isLocalAbsolutePath('/private/tmp/fixture/file', 'darwin'));
});

test('upload and download reject a relative spelling that resolves inside their authorized root', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'atd-transfer-path-'));
  const previousCwd = process.cwd();
  t.after(async () => {
    process.chdir(previousCwd);
    await rm(dataDir, { recursive: true, force: true });
  });
  const dir = runDownloadDir(dataDir, 'run');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'fixture.txt');
  await writeFile(file, 'fixture');
  process.chdir(dir);
  const original = process.env.ATD_UPLOAD_ROOT;
  process.env.ATD_UPLOAD_ROOT = dir;
  t.after(() => {
    if (original === undefined) delete process.env.ATD_UPLOAD_ROOT;
    else process.env.ATD_UPLOAD_ROOT = original;
  });
  assert.deepEqual(await uploadFiles([file]), [await realpath(file)]);
  const bad = [
    path.relative(process.cwd(), file),
    process.platform === 'win32' ? '/tmp/foreign' : 'C:/foreign',
  ];
  for (const value of bad) {
    await assert.rejects(uploadFiles([value]), /outside the upload root/);
    const ctx = {
      runtime: { dataDir },
      runId: 'run',
      log: { warn() {} },
    } as unknown as CallContext;
    const result: ActionResult = {
      actionId: 'action',
      dispatch: 'settled',
      effect: 'verified',
      completedSteps: 1,
      retry: 'never',
      evidence: [],
      downloads: [{ name: 'fixture', path: value, bytes: 7 }],
    };
    const imported = await importDownloads(ctx, result);
    assert.deepEqual(imported.downloads, []);
    assert.deepEqual(imported.notImported, []);
    assert.equal(await readFile(file, 'utf8'), 'fixture');
  }
});
