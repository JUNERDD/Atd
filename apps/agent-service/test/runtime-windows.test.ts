import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runtimeSpawnSpec } from '@atd/app-kit/node';
import { LimitSampler, LimitWatch } from '../dist/plugins/runtime/limits.js';
import { RuntimeProcess, type RuntimeExit } from '../dist/plugins/runtime/process.js';

test(
  'Windows RuntimeProcess samples the real child, serves IPC, and stops gracefully',
  {
    skip: process.platform !== 'win32',
    timeout: 60_000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'atd-runtime-'));
    const versionDir = path.join(root, 'version');
    const dataDir = path.join(root, 'data');
    await mkdir(versionDir);
    const entry = 'entry.mjs';
    await writeFile(
      path.join(versionDir, entry),
      `
    import fs from 'node:fs';
    export default {
      api: { echo: (input) => ({ input, pid: process.pid }) },
      onStop(_ctx, reason) { fs.writeFileSync('stopped', reason); },
    };
  `,
    );

    let runtime: RuntimeProcess | undefined;
    let exit: RuntimeExit | undefined;
    const watch = new LimitWatch();
    let observed: () => void = () => undefined;
    const firstSample = new Promise<void>((resolve) => {
      observed = resolve;
    });
    const sampler = new LimitSampler(() =>
      runtime?.pid
        ? [
            {
              pid: runtime.pid,
              watch,
              sampled: observed,
              exceeded: () =>
                assert.fail('The sandbox smoke fixture exceeded its resource limits.'),
            },
          ]
        : [],
    );
    try {
      runtime = new RuntimeProcess(
        runtimeSpawnSpec({
          runtimeId: 'sandbox-smoke',
          versionDir,
          entry,
          dataDir,
          profileDir: path.join(root, 'profile'),
          tier: 'sandboxed',
          network: 'denied',
          background: true,
          maxOldSpaceMiB: 256,
        }),
        {
          capCall: () => undefined,
          subscribe: () => undefined,
          cancelCap: () => undefined,
          publish: () => undefined,
          log: () => undefined,
          widgetReload: () => undefined,
          protocolError: (message) => assert.fail(message),
          exit: (info) => {
            exit = info;
          },
        },
        {
          label: 'The smoke runtime',
          unavailable: 'runtime_unavailable',
          failure: (code, message) => new Error(`${code}: ${message}`),
        },
      );
      assert.deepEqual((await runtime.ready).api, ['echo']);
      assert.ok(runtime.pid);
      sampler.update();
      const input = 'こんにちは 🌎'.repeat(100_000);
      const result = await runtime.call({ kind: 'api', name: 'echo' }, input, {
        timeoutMs: 10_000,
      });
      assert.deepEqual(result, { input, pid: runtime.pid });
      await firstSample;
      assert.ok(watch.usage && watch.usage.rssBytes > 0);
      await runtime.stop('service');
      assert.equal(exit?.expected, true, exit?.stderr);
      assert.equal(exit?.code, 0, exit?.stderr);
      assert.equal(await readFile(path.join(dataDir, 'stopped'), 'utf8'), 'service');
    } finally {
      sampler.stop();
      await runtime?.stop('service');
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
