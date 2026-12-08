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

test('runtime path observations canonicalize redirected base anchors and allow strictly in-root directory junctions', async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'atd-runtime-redirect-'));
  const previousLocal = process.env.LOCALAPPDATA;
  try {
    const root = await realpath(temporary);
    const devDrive = path.join(root, 'dev-drive');
    const profileParent = path.join(root, 'Users', 'Jane', 'AppData');
    const redirectedLocal = path.join(profileParent, 'Local');
    const outside = path.join(root, 'outside');
    await Promise.all([
      mkdir(
        path.join(
          devDrive,
          'AgentService',
          'plugins',
          'revisions',
          'demo',
          'rev1',
          'packages',
          'runtime',
        ),
        {
          recursive: true,
        },
      ),
      mkdir(profileParent, { recursive: true }),
      mkdir(outside, { recursive: true }),
    ]);
    await symlink(devDrive, redirectedLocal, 'junction');
    process.env.LOCALAPPDATA = redirectedLocal;

    const physicalCode = path.join(
      devDrive,
      'AgentService',
      'plugins',
      'revisions',
      'demo',
      'rev1',
    );
    const physicalEntry = path.join(physicalCode, 'packages', 'runtime', 'index.mjs');
    await writeFile(physicalEntry, 'export default {};');
    await writeFile(path.join(outside, 'index.mjs'), 'export default {};');

    await symlink(
      path.join(physicalCode, 'packages', 'runtime'),
      path.join(physicalCode, 'linked'),
      'junction',
    );
    await symlink(outside, path.join(physicalCode, 'escape'), 'junction');
    await symlink(
      path.join(physicalCode, 'packages', 'runtime'),
      path.join(outside, 'back'),
      'junction',
    );
    await symlink(physicalCode, path.join(physicalCode, 'self'), 'junction');

    const aliasedCode = path.join(
      redirectedLocal,
      'AgentService',
      'plugins',
      'revisions',
      'demo',
      'rev1',
    );
    const aliasedData = path.join(redirectedLocal, 'AgentService', 'plugins', 'data', 'demo');
    const observed = windowsRuntimePaths(aliasedCode, 'linked/index.mjs', aliasedData);
    assert.equal(observed.code.path, physicalCode);
    assert.equal(observed.entry.path, physicalEntry);
    assert.equal(
      observed.data.path,
      path.join(devDrive, 'AgentService', 'plugins', 'data', 'demo'),
    );
    assert.deepEqual(observed.data.identities.slice(-2), [null, null]);

    assert.throws(
      () => windowsRuntimePaths(aliasedCode, 'escape/index.mjs', aliasedData),
      /leads outside/,
    );
    assert.throws(
      () => windowsRuntimePaths(aliasedCode, 'escape/back/index.mjs', aliasedData),
      /leads outside/,
    );
    assert.throws(
      () => windowsRuntimePaths(aliasedCode, 'self/packages/runtime/index.mjs', aliasedData),
      /leads outside/,
    );
    await mkdir(path.join(physicalCode, 'a', 'b'), { recursive: true });
    await symlink(
      path.join(physicalCode, 'packages'),
      path.join(physicalCode, 'a', 'b', 'up-link'),
      'junction',
    );
    assert.throws(
      () => windowsRuntimePaths(aliasedCode, 'a/b/up-link/../../outside.mjs', aliasedData),
      /leads outside/,
    );

    const storeDataParent = path.join(devDrive, 'AgentService', 'plugins', 'data');
    await symlink(outside, storeDataParent, 'junction');
    assert.throws(
      () => windowsRuntimePaths(aliasedCode, 'linked/index.mjs', aliasedData),
      /data path is missing or redirects/,
    );
  } finally {
    if (previousLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocal;
    await rm(temporary, { recursive: true, force: true });
  }
});

test('runtime path observations reject redirected store-owned plugins and apps subtrees while allowing explicit serviceRoot redirection', async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'atd-runtime-store-integrity-'));
  try {
    const root = await realpath(temporary);
    const physicalService = path.join(root, 'physical-service');
    const flagServiceRoot = path.join(root, 'mounted-service');
    const externalPlugins = path.join(root, 'external-plugins');
    const externalApp = path.join(root, 'external-app');
    await Promise.all([
      mkdir(path.join(physicalService, 'apps', 'app-valid', 'versions', '.rev-1', 'server'), {
        recursive: true,
      }),
      mkdir(path.join(externalPlugins, 'revisions', 'p1', 'r1'), { recursive: true }),
      mkdir(path.join(externalApp, 'versions', '.rev-1', 'server'), { recursive: true }),
    ]);
    await writeFile(
      path.join(physicalService, 'apps', 'app-valid', 'versions', '.rev-1', 'server', 'index.mjs'),
      'export default {};',
    );
    await writeFile(
      path.join(externalPlugins, 'revisions', 'p1', 'r1', 'index.mjs'),
      'export default {};',
    );
    await writeFile(
      path.join(externalApp, 'versions', '.rev-1', 'server', 'index.mjs'),
      'export default {};',
    );
    await symlink(physicalService, flagServiceRoot, 'junction');

    const validAppObserved = windowsRuntimePaths(
      path.join(flagServiceRoot, 'apps', 'app-valid', 'versions', '.rev-1'),
      path.join('server', 'index.mjs'),
      path.join(flagServiceRoot, 'apps', 'app-valid', 'data'),
      flagServiceRoot,
    );
    assert.equal(
      validAppObserved.code.path,
      path.join(physicalService, 'apps', 'app-valid', 'versions', '.rev-1'),
    );
    assert.equal(
      validAppObserved.data.path,
      path.join(physicalService, 'apps', 'app-valid', 'data'),
    );

    await symlink(externalPlugins, path.join(physicalService, 'plugins'), 'junction');
    assert.throws(
      () =>
        windowsRuntimePaths(
          path.join(flagServiceRoot, 'plugins', 'revisions', 'p1', 'r1'),
          'index.mjs',
          path.join(flagServiceRoot, 'plugins', 'data', 'p1'),
          flagServiceRoot,
        ),
      /code path is missing or redirects/,
    );

    await symlink(externalApp, path.join(physicalService, 'apps', 'app-redirected'), 'junction');
    assert.throws(
      () =>
        windowsRuntimePaths(
          path.join(flagServiceRoot, 'apps', 'app-redirected', 'versions', '.rev-1'),
          path.join('server', 'index.mjs'),
          path.join(flagServiceRoot, 'apps', 'app-redirected', 'data'),
          flagServiceRoot,
        ),
      /code path is missing or redirects/,
    );

    const redirectedVersion = path.join(physicalService, 'version-junction');
    await symlink(
      path.join(externalPlugins, 'revisions', 'p1', 'r1'),
      redirectedVersion,
      'junction',
    );
    assert.throws(
      () =>
        windowsRuntimePaths(
          redirectedVersion,
          'index.mjs',
          path.join(redirectedVersion, 'uncreated-data'),
          flagServiceRoot,
        ),
      /code path is missing or redirects/,
    );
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
