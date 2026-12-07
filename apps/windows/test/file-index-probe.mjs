import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { FileIndex, __napiBindingTarget, readVerifiedAttachment } from '@atd/file-index';

const [, , fixture, operation] = process.argv;
assert.equal(__napiBindingTarget, 'native');
const home = await realpath(path.join(fixture, 'home'));
const index = await FileIndex.open(path.join(fixture, 'data'), { home, extensions: ['md', 'ini'] });

async function until(label, check) {
  const deadline = Date.now() + 60_000;
  while (!(await check())) {
    const status = index.status();
    assert.equal(status.error, undefined, label);
    assert.ok(Date.now() < deadline, label + ' timed out in ' + status.phase);
    await delay(80);
  }
}

const has = async (name) =>
  (await index.query(name, 20)).some((hit) => hit.path === path.join(home, name));

async function watch() {
  index.start();
  await until('initial walk', () => index.status().phase === 'watching');
  for (const name of ['保留.md', '原名.md', '删除.md']) {
    await writeFile(path.join(home, name), 'saved');
  }
  const folders = Array.from({ length: 64 }, (_, i) => '资料 ' + String(i).padStart(2, '0'));
  const names = Array.from({ length: 80 }, (_, i) => 'Report-' + i + '.md');
  for (const folder of folders) {
    const dir = path.join(home, folder);
    await mkdir(dir);
    await Promise.all(names.map((name) => writeFile(path.join(dir, name), 'x')));
  }
  for (const folder of folders) {
    const expected = new Set(names.map((name) => path.join(home, folder, name)));
    await until('burst in ' + folder, async () => {
      const matches = await index.query('~' + path.sep + folder + path.sep, 100);
      const actual = new Set(matches.map((hit) => hit.path));
      return expected.size === actual.size && [...expected].every((name) => actual.has(name));
    });
  }
  if (process.platform === 'win32') {
    const outside = path.join(fixture, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'junction-only.md'), 'outside');
    await symlink(outside, path.join(home, 'linked'), 'junction');
    await writeFile(path.join(home, 'desktop.ini'), 'hidden by rule');
    const system = path.join(home, 'system-only.md');
    await writeFile(system, 'hidden by attribute');
    execFileSync('attrib.exe', ['+S', system]);
  }
  await until(
    'steady entries',
    async () => (await has('保留.md')) && (await has('原名.md')) && (await has('删除.md')),
  );
}

async function reopen() {
  assert.equal(index.status().phase, 'idle');
  assert.ok(await has('保留.md'), 'a matching snapshot must answer before the watcher starts');
  index.start();
  await until(
    'reconciliation',
    async () =>
      index.status().phase === 'watching' &&
      (await has('离线新增.md')) &&
      (await has('离线改名.md')),
  );
  assert.equal(await has('原名.md'), false);
  assert.equal(await has('删除.md'), false);
  if (process.platform === 'win32') {
    const retained = await realpath(path.join(home, '保留.md'));
    assert.deepEqual(await readVerifiedAttachment(retained, 1024), Buffer.from('saved'));
    await assert.rejects(readVerifiedAttachment(retained, 1), /verifiedReadTooLarge/);
    assert.equal(await has('system-only.md'), false);
    assert.equal(await has('desktop.ini'), false);
    assert.ok(
      !(await index.query('junction-only', 10)).some((hit) => hit.name === 'junction-only.md'),
    );
    const pasted = path.join(home.toUpperCase(), '资料 00', 'Report-0.md');
    const hits = await index.query(pasted, 100);
    assert.ok(hits.some((hit) => hit.path === path.join(home, '资料 00', 'Report-0.md')));
  }
}

try {
  if (operation === 'watch') await watch();
  else if (operation === 'reopen') await reopen();
  else throw new Error('unknown probe operation');
} finally {
  await index.close();
}
