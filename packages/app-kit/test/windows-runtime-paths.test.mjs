import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runtimeSpawnSpec, spawnSandboxChild } from '../dist/node/index.js';

import { windowsRuntimePaths } from '../dist/node/windows-runtime-paths.js';

test('runtime path observations preserve the intended missing data suffix without creating it', async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'atd-runtime-observe-'));
  try {
    const root = await realpath(temporary);
    const code = path.join(root, 'ordinary');
    const entry = 'entry.mjs';
    const data = path.join(root, 'missing', 'data');
    await mkdir(code);
    await writeFile(path.join(code, entry), 'export default {};');

    const observed = windowsRuntimePaths(code, entry, data);
    assert.equal(observed.data.path, data);
    assert.equal(observed.code.path, code);
    assert.deepEqual(observed.code.identities, observed.entry.identities.slice(0, -1));
    assert.deepEqual(observed.data.identities.slice(-2), [null, null]);
    assert.deepEqual(await readdir(root), ['ordinary']);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

async function verifyNativeDenial(t, spec, reason) {
  const child = spawnSandboxChild(spec);
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.resume();
  const error = (error) => {
    stderr += String(error);
  };
  child.on('error', error);
  const closed = once(child, 'close');
  const abort = () => child.kill('SIGKILL');
  t.signal.addEventListener('abort', abort, { once: true });
  try {
    assert.deepEqual(await closed, [70, null], stderr);
    assert.equal(child.pid, undefined, stderr);
    assert.match(stderr, reason);
  } finally {
    t.signal.removeEventListener('abort', abort);
  }
}

test(
  'Windows runtime path validation stops before creating data below a changed or overlapping root',
  { skip: process.platform !== 'win32', timeout: 60_000 },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atd-win-runtime-paths-'));
    const versionDir = path.join(root, 'version');
    const parent = path.join(root, 'data');
    const other = path.join(root, 'ordinary');
    const dataDir = path.join(parent, 'missing');
    const profileDir = path.join(root, 'profile');
    const entry = 'entry.mjs';
    const previousLocal = process.env.LOCALAPPDATA;
    const local = path.join(root, 'local');
    try {
      await Promise.all([mkdir(versionDir), mkdir(parent), mkdir(other), mkdir(local)]);
      process.env.LOCALAPPDATA = local;
      await writeFile(path.join(versionDir, entry), 'export default {};');
      const options = {
        runtimeId: 'sandbox-smoke',
        versionDir,
        entry,
        dataDir,
        profileDir,
        tier: 'sandboxed',
        network: 'denied',
      };
      const spec = runtimeSpawnSpec(options);
      assert.deepEqual(
        await readdir(parent),
        [],
        'spec creation performs no data-directory writes',
      );
      await rename(parent, path.join(root, 'retained'));
      await mkdir(parent);
      await verifyNativeDenial(t, spec, /path identity changed/);
      assert.deepEqual(await readdir(parent), []);

      await rename(parent, path.join(root, 'replacement'));
      await symlink(other, parent, 'junction');
      assert.throws(() => runtimeSpawnSpec(options), /data path.*redirects/);
      assert.deepEqual(await readdir(other), []);

      const overlap = path.join(versionDir, 'uncreated-data');
      await verifyNativeDenial(
        t,
        runtimeSpawnSpec({ ...options, dataDir: overlap }),
        /code and data paths overlap/,
      );
      assert.deepEqual(await readdir(versionDir), [entry]);
    } finally {
      if (previousLocal === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previousLocal;
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
