import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { runVersionProbe } from '../dist/diagnostics/version-probe.js';

async function withWindowsShim(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-probe-&!() %-'));
  const originalPath = process.env.Path;
  const originalExtensions = process.env.PATHEXT;
  process.env.Path = `"${dir}";${path.dirname(process.execPath)};${originalPath ?? ''}`;
  process.env.PATHEXT = '.BAT;.CMD;.EXE';
  try {
    await run(dir);
  } finally {
    if (originalPath === undefined) delete process.env.Path;
    else process.env.Path = originalPath;
    if (originalExtensions === undefined) delete process.env.PATHEXT;
    else process.env.PATHEXT = originalExtensions;
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

test(
  'Windows npx shim lookup honors PATH and PATHEXT',
  {
    skip: process.platform !== 'win32',
    timeout: 20_000,
  },
  async () =>
    withWindowsShim(async (dir) => {
      await writeFile(path.join(dir, 'npx.bat'), '@echo off\r\necho 123.45.6\r\n');
      await writeFile(path.join(dir, 'npx.cmd'), '@echo off\r\necho 99.0.0\r\n');
      assert.deepEqual(await runVersionProbe('npx', ['--version'], 5000), {
        ok: true,
        version: '123.45.6',
        errorKind: null,
      });
    }),
);

for (const reason of ['timeout', 'abort'] as const) {
  test(
    `Windows npx ${reason} waits for the batch file's Node child to exit`,
    {
      skip: process.platform !== 'win32',
      timeout: 25_000,
    },
    async () =>
      withWindowsShim(async (dir) => {
        const pidFile = path.join(dir, 'pid');
        await writeFile(path.join(dir, 'npx.cmd'), '@echo off\r\nnode "%~dp0worker.mjs"\r\n');
        await writeFile(
          path.join(dir, 'worker.mjs'),
          `
      import { writeFileSync } from 'node:fs';
      writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      setTimeout(() => process.exit(0), 12000);
    `,
        );
        const cancellation = new AbortController();
        const probe = runVersionProbe(
          'npx',
          ['--version'],
          reason === 'timeout' ? 5000 : 15000,
          cancellation.signal,
        );
        try {
          const deadline = performance.now() + 4500;
          let pid = 0;
          while (performance.now() < deadline && pid === 0) {
            const text = await readFile(pidFile, 'utf8').catch(() => '');
            if (/^\d+$/.test(text)) pid = Number(text);
            if (pid === 0) await sleep(25);
          }
          assert.ok(pid > 0, 'The shim did not start its fixture child.');
          assert.equal(process.kill(pid, 0), true);
          if (reason === 'abort') cancellation.abort();
          assert.deepEqual(await probe, { ok: false, version: null, errorKind: 'timeout' });
          assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
        } finally {
          cancellation.abort();
          await probe;
        }
      }),
  );
}
