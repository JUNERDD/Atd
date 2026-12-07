import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from '../packaging/release/tools.mjs';

test('the per-user Velopack gate and its two rename failure outcomes', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'atd-per-user-test-'));
  try {
    const source = fileURLToPath(new URL('../packaging/release/per_user.rs', import.meta.url));
    const program = path.join(temp, process.platform === 'win32' ? 'policy.exe' : 'policy');
    await run('rustc', ['--edition=2021', '--test', source, '-o', program]);
    const report = await run(program, [], {
      capture: true,
      env: { ...process.env, ATD_SDK_TEST_TEMP: temp },
    });
    assert.match(report, /test result: ok\. 3 passed; 0 failed; 0 ignored/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
