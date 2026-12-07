const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');

const BROKER = 'ATD_WINDOWS_SANDBOX_BROKER';
const input = '你好🌍'.repeat(120_000);

async function main() {
  const root = fs.realpathSync.native(process.argv[2]);
  const [appKit, serviceRuntime] = process.argv.slice(3);
  const outside = path.join(root, 'escaped');
  const versionDir = path.join(root, 'code');
  const deadline = Date.now() + 15_000;
  while (!fs.existsSync(path.join(root, 'run-service'))) {
    assert.ok(Date.now() < deadline, 'Shell did not release the service after assigning its Job.');
    await delay(25);
  }
  const [{ runtimeSpawnSpec }, { RuntimeProcess }] = await Promise.all(
    [appKit, serviceRuntime].map((entry) => import(pathToFileURL(entry).href)),
  );

  function launch(label, { broker = process.env[BROKER], kernelProbe = false } = {}) {
    const dataDir = path.join(root, `data-${label}`);
    const spec = runtimeSpawnSpec({
      runtimeId: 'sandbox-smoke',
      versionDir,
      entry: 'worker.cjs',
      dataDir,
      profileDir: path.join(root, `profile-${label}`),
      tier: 'sandboxed',
      network: 'denied',
      background: true,
    });
    assert.equal(spec.supervised, true);
    if (broker === null) delete spec.env[BROKER];
    else spec.env[BROKER] = broker;
    if (kernelProbe) {
      // As in the startup self-check, let this one temp-file probe reach the OS permission check.
      const policy = JSON.parse(fs.readFileSync(spec.profilePath, 'utf8'));
      assert.equal(policy.mode, 'appcontainer');
      policy.argv.splice(1, 0, `--allow-fs-write=${outside}`);
      fs.writeFileSync(spec.profilePath, JSON.stringify(policy));
    }
    const capsule = path.basename(path.dirname(spec.profilePath));
    assert.match(capsule, /^launch-[0-9a-f]{32}$/);
    const logs = [];
    const protocolErrors = [];
    let exit;
    const runtime = new RuntimeProcess(
      spec,
      {
        capCall: () => undefined,
        subscribe: () => undefined,
        cancelCap: () => undefined,
        publish: () => undefined,
        log: (level, message) => logs.push({ level, message }),
        widgetReload: () => undefined,
        protocolError: (message) => protocolErrors.push(message),
        exit: (info) => {
          exit = info;
        },
      },
      {
        label: `Sandbox fixture ${label}`,
        unavailable: 'runtime_unavailable',
        failure: (code, message) => new Error(`${code}: ${message}`),
      },
    );
    return {
      runtime,
      dataDir,
      capsule,
      logs,
      protocolErrors,
      get exit() {
        return exit;
      },
    };
  }

  async function checkRejection(label, broker, expected) {
    const run = launch(label, { broker });
    try {
      await assert.rejects(run.runtime.ready, expected);
      assert.equal(run.exit?.expected, false, run.exit?.stderr);
      assert.equal(run.exit?.code, 70, run.exit?.stderr);
      assert.match(run.exit.stderr, expected);
      assert.ok(!fs.existsSync(path.join(run.dataDir, 'started')));
    } finally {
      await run.runtime.stop('service');
    }
  }

  async function callWorker(run) {
    assert.deepEqual((await run.runtime.ready).api, ['echo']);
    const value = await run.runtime.call({ kind: 'api', name: 'echo' }, input, {
      timeoutMs: 10_000,
    });
    assert.equal(value.input, input);
    assert.equal(value.pid, run.runtime.pid);
    assert.ok(value.pid > 0 && value.pid !== process.pid);
    assert.ok(value.guardian > 0 && value.guardian !== value.pid && value.guardian !== process.pid);
    assert.ok(['EACCES', 'EPERM'].includes(value.permission), value.permission);
    assert.deepEqual(run.protocolErrors, []);
    return value;
  }

  await checkRejection('external-job', null, /an external Job owns this process/);
  const missing = `\\\\.\\pipe\\atd-sandbox-broker-${randomBytes(16).toString('hex')}`;
  await checkRejection('missing-broker', missing, /connect to the declared Windows sandbox broker/);

  const ordered = launch('ordered', { kernelProbe: true });
  try {
    await callWorker(ordered);
    await ordered.runtime.stop('service');
    assert.equal(ordered.exit?.expected, true, ordered.exit?.stderr);
    assert.equal(ordered.exit?.code, 0, ordered.exit?.stderr);
    assert.equal(ordered.exit?.signal, null, ordered.exit?.stderr);
    assert.deepEqual(
      ordered.logs.filter(({ message }) => message === 'stdout 世界').map(({ level }) => level),
      ['info'],
    );
    assert.deepEqual(
      ordered.logs.filter(({ message }) => message === 'stderr 世界').map(({ level }) => level),
      ['error'],
    );
    assert.equal(fs.readFileSync(path.join(ordered.dataDir, 'stopped'), 'utf8'), 'service');
  } finally {
    await ordered.runtime.stop('service');
  }

  const live = launch('abrupt', { kernelProbe: true });
  try {
    const { pid, guardian } = await callWorker(live);
    const record = `${pid}\n${guardian}\n${live.capsule}\n`;
    fs.writeFileSync(path.join(root, 'live-worker'), record, { flag: 'wx' });
    // The shell closes the service Job while this RuntimeProcess remains active.
    for (;;) await delay(1000);
  } finally {
    await live.runtime.stop('service');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
