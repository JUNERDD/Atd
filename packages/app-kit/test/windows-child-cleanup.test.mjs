import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSandboxChild } from '../dist/node/child.js';

test(
  'Capsule release starts after final output and does not delay a timed-out close',
  {
    timeout: 20_000,
  },
  async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'atd-supervised-close-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const profilePath = path.join(dir, 'policy.json');
    const wrapper = path.join(dir, 'wrapper.mjs');
    await writeFile(
      wrapper,
      `
      import { writeFileSync } from 'node:fs';
      import path from 'node:path';
      writeFileSync(path.join(process.cwd(), 'guardian.started'), '');
      console.log('late stdout');
      console.error('late stderr');
      process.exitCode = 70;
    `,
    );

    let stdout = '';
    let stderr = '';
    const releases = [];
    const done = Promise.withResolvers();
    t.after(done.resolve);
    const child = spawnSandboxChild({
      command: process.execPath,
      cwd: dir,
      args: [wrapper],
      env: process.env,
      profilePath,
      supervised: true,
      ipc: true,
      async cleanup() {
        releases.push({
          stdout,
          stderr,
          keyPresent: existsSync(path.join(dir, 'ipc.key')),
          guardianFinished: existsSync(path.join(dir, 'guardian.done')),
        });
        await done.promise;
      },
    });
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    const errors = [];
    child.on('error', (error) => errors.push(error.message));
    const closed = await new Promise((resolve) =>
      child.once('close', (code, signal) => resolve([code, signal])),
    );
    assert.deepEqual(closed, [null, null]);
    assert.deepEqual(errors, ['The Windows sandbox guardian did not confirm cleanup in time.']);
    assert.deepEqual(releases, [
      {
        stdout: 'late stdout\n',
        stderr: 'late stderr\n',
        keyPresent: true,
        guardianFinished: false,
      },
    ]);
    await writeFile(path.join(dir, 'guardian.done'), '');
    done.resolve();
  },
);
