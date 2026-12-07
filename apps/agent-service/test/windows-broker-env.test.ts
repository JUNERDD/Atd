import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const key = 'ATD_WINDOWS_SANDBOX_BROKER';
const broker = String.raw`\\.\pipe\atd-sandbox-broker-0123456789abcdef0123456789abcdef`;

test('the service captures its broker before a general child can inherit it', () => {
  for (const endpoint of [undefined, broker, '']) {
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.toUpperCase() === key) delete env[name];
    if (endpoint !== undefined) env[key] = endpoint;
    const entry = new URL('../dist/index.js', import.meta.url).href;
    const probe = `
      import ${JSON.stringify(entry)};
      import { spawnSync } from 'node:child_process';
      import { windowsBrokerEnvironment } from '@atd/app-kit/windows-broker';
      const key = ${JSON.stringify(key)};
      const child = spawnSync(process.execPath, ['-e', 'process.exit(process.env.' + key + ' === undefined ? 0 : 1)']);
      console.log(JSON.stringify([key in process.env, child.status, windowsBrokerEnvironment()]));
    `;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
      cwd: new URL('..', import.meta.url),
      env,
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout.trim()), [
      false,
      0,
      endpoint === undefined ? {} : { [key]: endpoint },
    ]);
  }
});
