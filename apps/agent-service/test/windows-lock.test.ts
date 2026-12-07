import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  acquireWindowsFileLock,
  checkWindowsDataRoot,
  prepareWindowsDataRoot,
  tryDatabaseLock,
} from '../dist/windows-storage.js';

async function temporaryRoot(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-lock-test-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  return root;
}

test('SQLite owner lock excludes same-process contenders and retries a failed release', async (t) => {
  const root = await temporaryRoot(t);
  const marker = path.join(root, 'owner');
  await writeFile(marker, '');
  const release = tryDatabaseLock(marker);
  assert.ok(release);
  assert.equal(tryDatabaseLock(marker), undefined);

  const close = t.mock.method(DatabaseSync.prototype, 'close', () => {
    throw new Error('injected close failure');
  });
  try {
    await assert.rejects(release(), /injected close failure/);
  } finally {
    close.mock.restore();
  }
  assert.equal(tryDatabaseLock(marker), undefined);
  await release();
  await release();
  const reacquired = tryDatabaseLock(marker);
  assert.ok(reacquired);
  await reacquired();
  assert.equal((await lstat(marker)).size, 0);
});

test('SQLite owner lock lives with its Node process and recovers after abrupt exit', async (t) => {
  const root = await temporaryRoot(t);
  const marker = path.join(root, 'owner');
  const ready = path.join(root, 'ready');
  const moduleUrl = new URL('../dist/windows-storage.js', import.meta.url).href;
  const code = `
    import { writeFile } from 'node:fs/promises';
    import { tryDatabaseLock } from ${JSON.stringify(moduleUrl)};
    const release = tryDatabaseLock(process.argv[1]);
    if (!release) throw Error('fixture could not lock');
    await writeFile(process.argv[2], 'locked');
    setTimeout(() => {}, 60_000);
  `;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', code, marker, ready], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const exit = once(holder, 'exit');
  try {
    const deadline = performance.now() + 10_000;
    while (performance.now() < deadline && holder.exitCode === null) {
      if ((await readFile(ready, 'utf8').catch(() => '')) === 'locked') break;
      await sleep(20);
    }
    assert.equal(await readFile(ready, 'utf8'), 'locked');
    assert.equal(tryDatabaseLock(marker), undefined);
  } finally {
    holder.kill();
    await exit;
  }
  const release = tryDatabaseLock(marker);
  assert.ok(release);
  await release();
});

test(
  'Windows interrupted lock preparation leaves an empty and acquirable marker',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const root = await temporaryRoot(t);
    const marker = path.join(root, '.service-owner');
    const controller = new AbortController();
    const pending = acquireWindowsFileLock(marker, 0, controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    const release = await acquireWindowsFileLock(marker);
    assert.ok(release);
    try {
      assert.equal(await acquireWindowsFileLock(marker), undefined);
    } finally {
      await release();
    }
    assert.equal((await lstat(marker)).size, 0);
  },
);

test(
  'Windows authority validation creates a private root and rejects links in existing metadata or ancestors',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const fixture = await temporaryRoot(t);
    const root = path.join(fixture, 'nested', 'service');
    await prepareWindowsDataRoot(root);
    await checkWindowsDataRoot(root);
    const endpoint = path.join(root, 'endpoint.json');
    const otherName = path.join(root, 'another-file');
    await writeFile(endpoint, '{}');
    await checkWindowsDataRoot(root);
    await link(endpoint, otherName);
    await assert.rejects(checkWindowsDataRoot(root), /regular unlinked file/);
    assert.equal(await readFile(otherName, 'utf8'), '{}');
    await rm(otherName);
    await checkWindowsDataRoot(root);

    const redirected = path.join(fixture, 'redirected');
    await symlink(path.dirname(root), redirected, 'junction');
    await assert.rejects(checkWindowsDataRoot(path.join(redirected, 'service')), /NTFS ancestor/);
    await assert.rejects(prepareWindowsDataRoot(path.join(redirected, 'new')), /NTFS ancestor/);
    await assert.rejects(lstat(path.join(fixture, 'nested', 'new')), { code: 'ENOENT' });
  },
);

test(
  'Windows authority validation refuses a shared existing root without rewriting its ACL',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const fixture = await temporaryRoot(t);
    const root = path.join(fixture, 'shared');
    await mkdir(root);
    const systemRoot = process.env.SystemRoot ?? '';
    const icacls = path.join(systemRoot, 'System32', 'icacls.exe');
    const child = spawn(icacls, [root, '/grant', '*S-1-5-32-545:(OI)(CI)(M)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    assert.equal((await once(child, 'exit'))[0], 0);
    const acl = await lstat(root);
    await assert.rejects(prepareWindowsDataRoot(root), /untrusted Windows principal/);
    await assert.rejects(checkWindowsDataRoot(root), /untrusted Windows principal/);
    assert.equal((await lstat(root)).ctimeMs, acl.ctimeMs);
  },
);

test(
  'Windows credential directory pin is released when its owning Node process exits abruptly',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await temporaryRoot(t);
    const original = path.join(root, 'original');
    const moved = path.join(root, 'moved');
    const ready = path.join(root, 'ready');
    const moduleUrl = new URL('../dist/windows-storage.js', import.meta.url).href;
    const code = `
      import { writeFile } from 'node:fs/promises';
      import { withWindowsPrivateDirectory } from ${JSON.stringify(moduleUrl)};
      await withWindowsPrivateDirectory(process.argv[1], async () => {
        await writeFile(process.argv[2], 'locked');
        await new Promise((resolve) => setTimeout(resolve, 60_000));
      });
    `;
    const holder = spawn(process.execPath, ['--input-type=module', '-e', code, original, ready], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const exit = once(holder, 'exit');
    try {
      const deadline = performance.now() + 15_000;
      while (performance.now() < deadline && holder.exitCode === null) {
        if ((await readFile(ready, 'utf8').catch(() => '')) === 'locked') break;
        await sleep(20);
      }
      assert.equal(await readFile(ready, 'utf8'), 'locked');
      await assert.rejects(rename(original, moved));
    } finally {
      holder.kill();
      await exit;
    }
    const deadline = performance.now() + 5_000;
    for (;;) {
      try {
        await rename(original, moved);
        break;
      } catch (error) {
        if (performance.now() >= deadline) throw error;
        await sleep(20);
      }
    }
    assert.ok((await lstat(moved)).isDirectory());
  },
);
