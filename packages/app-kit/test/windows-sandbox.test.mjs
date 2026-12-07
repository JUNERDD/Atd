import '../../../apps/agent-service/scripts/test-local-app-data.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import {
  buildApp,
  buildPlugin,
  loadToolchain,
  npmSelfCheck,
  preparePluginStaging,
  prepareStaging,
  runtimeSpawnSpec,
  selfCheckSandbox,
  spawnSandboxChild,
  typecheckApp,
  typecheckPlugin,
} from '../dist/node/index.js';

const windows = { skip: process.platform !== 'win32', timeout: 300_000 };

async function scratch(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'Atd Sandbox Test-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

async function runtimeOptions(dir) {
  const versionDir = path.join(dir, 'version');
  await mkdir(versionDir);
  const entry = 'runtime.mjs';
  await writeFile(
    path.join(versionDir, entry),
    `
    import fs from 'node:fs';
    export default {
      api: {
        echo: (input) => ({ input, pid: process.pid }),
        ping: async () => {
          const res = await fetch('https://registry.npmjs.org/-/ping', { signal: AbortSignal.timeout(15000) });
          return res.status;
        },
      },
      onStart() {
        console.log('stdout 日本語');
        console.error('stderr 中文');
      },
      onStop(_ctx, reason) { fs.writeFileSync('stopped', reason); },
    };
  `,
  );
  return {
    runtimeId: 'sandbox-smoke',
    versionDir,
    entry,
    dataDir: path.join(dir, 'data'),
    profileDir: path.join(dir, 'profile'),
    tier: 'sandboxed',
    network: 'denied',
  };
}

function nextMessage(child, predicate) {
  return new Promise((resolve, reject) => {
    const unsub = () => {
      child.off('message', receive);
      child.off('close', exit);
      child.off('error', fail);
    };
    const receive = (message) => {
      if (predicate(message)) {
        unsub();
        resolve(message);
      }
    };
    const exit = (code, signal) => fail(new Error(`Runtime exited (${signal ?? code}).`));
    const fail = (error) => {
      unsub();
      reject(error);
    };
    child.on('message', receive);
    child.on('close', exit);
    child.on('error', fail);
  });
}

test(
  'Windows denied and public-internet sandbox profiles pass the startup probes',
  windows,
  async (t) => {
    const workDir = await scratch(t);
    for (const network of ['denied', 'internet']) {
      const verdict = await selfCheckSandbox({ workDir, network });
      assert.equal(verdict.ok, true, JSON.stringify(verdict));
    }
  },
);

test(
  'Windows app and plugin build with native TypeScript, Rolldown and the npm installer',
  windows,
  async (t) => {
    const work = await scratch(t);
    const toolchain = loadToolchain();
    assert.equal(path.basename(toolchain.tsc), 'tsc.exe');
    const app = await prepareStaging(path.join(toolchain.root, 'template'), path.join(work, 'app'));
    assert.equal(app.ok, true, JSON.stringify(app));
    const plugin = await preparePluginStaging(
      path.join(toolchain.root, 'template-plugin'),
      path.join(work, 'plugin'),
    );
    assert.equal(plugin.ok, true, JSON.stringify(plugin));
    const appCheck = await typecheckApp({ app: app.app, workDir: path.join(work, 'app-tsc') });
    assert.equal(appCheck.ok, true, JSON.stringify(appCheck));
    const pluginCheck = await typecheckPlugin({
      plugin: plugin.plugin,
      workDir: path.join(work, 'plugin-tsc'),
    });
    assert.equal(pluginCheck.ok, true, JSON.stringify(pluginCheck));
    const appBuild = await buildApp({
      app: app.app,
      outDir: path.join(work, 'app-dist'),
      workDir: path.join(work, 'app-build'),
    });
    assert.equal(appBuild.ok, true, JSON.stringify(appBuild));
    const pluginBuild = await buildPlugin({
      plugin: plugin.plugin,
      outDir: path.join(work, 'plugin-dist'),
      workDir: path.join(work, 'plugin-build'),
    });
    assert.equal(pluginBuild.ok, true, JSON.stringify(pluginBuild));
    const npm = await npmSelfCheck({ workDir: path.join(work, 'npm') });
    assert.equal(npm.ok, true, JSON.stringify(npm));
  },
);

test(
  'Windows runtime transports Unicode, large IPC frames and separate stdout/stderr',
  windows,
  async (t) => {
    const options = await runtimeOptions(await scratch(t));
    const child = spawnSandboxChild(runtimeSpawnSpec(options));
    t.after(() => child.kill('SIGKILL'));
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    const closed = once(child, 'close');
    closed.catch(() => undefined);
    await nextMessage(child, (message) => message.t === 'ready');
    const input = '你好🌏'.repeat(120_000);
    const echo = nextMessage(child, (message) => message.t === 'result' && message.id === 'echo');
    assert.equal(
      child.send({
        t: 'call',
        id: 'echo',
        target: { kind: 'api', name: 'echo' },
        input,
        stream: false,
      }),
      true,
    );
    const result = await echo;
    assert.deepEqual(result, {
      t: 'result',
      id: 'echo',
      ok: true,
      value: { input, pid: child.pid },
    });
    assert.ok(child.pid > 0);
    assert.equal(child.send({ t: 'shutdown', reason: 'service' }), true);
    assert.deepEqual(await closed, [0, null], stdout + stderr);
    assert.match(stdout, /stdout 日本語/);
    assert.doesNotMatch(stdout, /stderr 中文/);
    assert.match(stderr, /stderr 中文/);
    assert.doesNotMatch(stderr, /stdout 日本語/);
    assert.equal(await readFile(path.join(options.dataDir, 'stopped'), 'utf8'), 'service');
  },
);

test('Windows internet profile reaches a public HTTPS endpoint', windows, async (t) => {
  const options = await runtimeOptions(await scratch(t));
  const child = spawnSandboxChild(runtimeSpawnSpec({ ...options, network: 'internet' }));
  t.after(() => child.kill('SIGKILL'));
  const closed = once(child, 'close');
  closed.catch(() => undefined);
  await nextMessage(child, (message) => message.t === 'ready');
  const pong = nextMessage(child, (message) => message.t === 'result' && message.id === 'ping');
  assert.equal(
    child.send({
      t: 'call',
      id: 'ping',
      target: { kind: 'api', name: 'ping' },
      input: null,
      stream: false,
    }),
    true,
  );
  assert.deepEqual(await pong, { t: 'result', id: 'ping', ok: true, value: 200 });
  assert.equal(child.send({ t: 'shutdown', reason: 'service' }), true);
  assert.deepEqual(await closed, [0, null]);
});

test('Windows Job reaps the runtime and capsule after abrupt owner exit', windows, async (t) => {
  const root = await scratch(t);
  const options = await runtimeOptions(root);
  const local = path.join(root, 'local');
  await mkdir(local);
  const recordFile = path.join(root, 'child.json');
  const entry = new URL('../dist/node/index.js', import.meta.url).href;
  const source = `
    import { once } from 'node:events';
    import path from 'node:path';
    import { writeFile } from 'node:fs/promises';
    import { runtimeSpawnSpec, spawnSandboxChild } from ${JSON.stringify(entry)};
    const spec = runtimeSpawnSpec(${JSON.stringify(options)});
    const child = spawnSandboxChild(spec);
    await once(child, 'message');
    const record = { pid: child.pid, directory: path.dirname(spec.profilePath) };
    await writeFile(${JSON.stringify(recordFile)}, JSON.stringify(record) + '\\n');
  `;
  const owner = spawn(process.execPath, ['--input-type=module', '--eval', source], {
    env: { ...process.env, LOCALAPPDATA: local },
    windowsHide: true,
    stdio: 'inherit',
  });
  t.after(() => owner.kill('SIGKILL'));
  let record;
  for (let i = 0; i < 300 && record === undefined; i += 1) {
    const text = await readFile(recordFile, 'utf8').catch(() => '');
    if (text.endsWith('\n')) record = JSON.parse(text);
    else await delay(100);
  }
  assert.ok(record?.pid > 0, 'The owner did not start its sandboxed child.');
  assert.equal(process.kill(record.pid, 0), true);
  assert.ok((await lstat(record.directory)).isDirectory());
  const exit = once(owner, 'exit');
  owner.kill('SIGKILL');
  await exit;
  let workerExited = false;
  let capsuleRemoved = false;
  for (let i = 0; i < 100 && !(workerExited && capsuleRemoved); i += 1) {
    if (!workerExited) {
      try {
        process.kill(record.pid, 0);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        workerExited = true;
      }
    }
    if (!capsuleRemoved) {
      try {
        await lstat(record.directory);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        capsuleRemoved = true;
      }
    }
    if (!(workerExited && capsuleRemoved)) await delay(100);
  }
  assert.ok(workerExited, 'The runtime survived the death of its owner.');
  assert.ok(capsuleRemoved, 'The guardian left private launch data after its owner died.');
});
