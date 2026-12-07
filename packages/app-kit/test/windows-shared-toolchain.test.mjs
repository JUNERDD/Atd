import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { on, once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runtimeSpawnSpec, spawnSandboxChild } from '../dist/node/index.js';

async function startWorker(t, root, revision, workers) {
  const versionDir = path.join(root, `version-${revision}`);
  const dataDir = path.join(root, `data-${revision}`);
  const entry = 'backend.mjs';
  await mkdir(versionDir);
  await writeFile(
    path.join(versionDir, entry),
    `
    import { createHash } from 'node:crypto';
    import fs from 'node:fs';
    import path from 'node:path';

    export default {
      api: {
        readToolchain(input) {
          const bootstrap = process.argv[1];
          return {
            revision: ${JSON.stringify(revision)},
            pid: process.pid,
            input,
            bootstrap,
            listed: fs.readdirSync(path.dirname(bootstrap)).includes(path.basename(bootstrap)),
            digest: createHash('sha256').update(fs.readFileSync(bootstrap)).digest('hex'),
          };
        },
      },
      onStop(_context, reason) {
        fs.writeFileSync('stopped', reason);
      },
    };
  `,
  );
  const spec = runtimeSpawnSpec({
    runtimeId: 'sandbox-smoke',
    versionDir,
    entry,
    dataDir,
    profileDir: path.join(root, `profile-${revision}`),
    tier: 'sandboxed',
    network: 'denied',
  });
  assert.equal(spec.supervised, true);
  const child = spawnSandboxChild(spec);
  let diagnostics = '';
  child.stdout.resume();
  child.stderr.setEncoding('utf8').on('data', (line) => {
    diagnostics += line;
  });
  child.on('error', (error) => {
    diagnostics += `${error.message}\n`;
  });
  let exited = false;
  const closed = new Promise((resolve) => {
    child.once('close', (code, signal) => {
      exited = true;
      resolve([code, signal]);
    });
  });
  workers.push(async () => {
    if (!exited) child.kill('SIGKILL');
    await closed;
  });

  async function receive(matches) {
    const signal = AbortSignal.any([t.signal, AbortSignal.timeout(30_000)]);
    try {
      for await (const [message] of on(child, 'message', { signal, close: ['close'] })) {
        if (matches(message)) return message;
      }
    } catch (error) {
      throw new Error(`Worker ${revision} stopped receiving messages.\n${diagnostics}`, {
        cause: error,
      });
    }
    assert.fail(`Worker ${revision} closed before its reply.\n${diagnostics}`);
  }

  const ready = await receive((message) => message.t === 'ready');
  assert.deepEqual(ready.registry.api, ['readToolchain']);
  assert.ok(child.pid > 0);

  return {
    pid: child.pid,
    async readToolchain(input) {
      assert.equal(
        child.send({
          t: 'call',
          id: input,
          target: { kind: 'api', name: 'readToolchain' },
          input,
          stream: false,
        }),
        true,
        diagnostics,
      );
      const result = await receive((message) => message.t === 'result' && message.id === input);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.value.revision, revision);
      assert.equal(result.value.pid, child.pid);
      assert.equal(result.value.input, input);
      assert.equal(result.value.listed, true);
      return result.value;
    },
    async stop() {
      assert.equal(exited, false, diagnostics);
      assert.equal(child.send({ t: 'shutdown', reason: 'service' }), true, diagnostics);
      const exit = await once(child, 'close', { signal: t.signal });
      assert.deepEqual(exit, [0, null], diagnostics);
      assert.equal(await readFile(path.join(dataDir, 'stopped'), 'utf8'), 'service');
    },
  };
}

test(
  'Windows runtimes sharing a toolchain stay usable after one worker stops',
  { skip: process.platform !== 'win32', timeout: 120_000 },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'Atd Shared Toolchain-'));
    const previousLocalAppData = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = root;
    const workers = [];
    try {
      const first = await startWorker(t, root, 'first', workers);
      const initial = await first.readToolchain('before-second');
      assert.equal(path.basename(initial.bootstrap), 'bootstrap.mjs');
      const digest = createHash('sha256')
        .update(await readFile(initial.bootstrap))
        .digest('hex');
      assert.equal(initial.digest, digest);

      const second = await startWorker(t, root, 'second', workers);
      assert.notEqual(first.pid, second.pid);
      const during = await Promise.all([
        first.readToolchain('first-while-shared'),
        second.readToolchain('second-while-shared'),
      ]);
      for (const value of during) {
        assert.equal(value.bootstrap, initial.bootstrap);
        assert.equal(value.digest, digest);
      }

      await first.stop();
      const remaining = await second.readToolchain('after-first-stopped');
      assert.equal(remaining.bootstrap, initial.bootstrap);
      assert.equal(remaining.digest, digest);
      await second.stop();
    } finally {
      await Promise.all(workers.map((reap) => reap()));
      if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previousLocalAppData;
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
