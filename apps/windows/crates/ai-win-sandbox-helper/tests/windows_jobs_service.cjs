const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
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

  assert.equal(process.env[BROKER], undefined);
  function configure(label) {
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
    return { dataDir, spec };
  }

  function launch(label, { broker, kernelProbe = false } = {}) {
    const { dataDir, spec } = configure(label);
    assert.equal(spec.supervised, true);
    if (broker === null) delete spec.env[BROKER];
    else if (broker !== undefined) spec.env[BROKER] = broker;
    else assert.match(spec.env[BROKER], /atd-sandbox-broker-[0-9a-f]{32}$/);
    if (kernelProbe) {
      // As in the startup self-check, let this one temp-file probe reach the OS permission check.
      const policy = JSON.parse(fs.readFileSync(spec.profilePath, 'utf8'));
      assert.equal(policy.mode, 'appcontainer');
      policy.argv.splice(1, 0, `--allow-fs-write=${outside}`);
      fs.writeFileSync(spec.profilePath, JSON.stringify(policy));
    }
    const capsulePath = path.dirname(spec.profilePath);
    const capsule = path.basename(capsulePath);
    assert.match(capsule, /^launch-[0-9a-f]{32}$/);
    assert.match(
      path.basename(path.dirname(capsulePath)),
      new RegExp(`^owner-${process.pid}-[0-9]+$`),
    );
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
      capsulePath,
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
      assert.ok(!fs.existsSync(run.capsulePath));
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
    assert.ok(!fs.existsSync(ordered.capsulePath));
  } finally {
    await ordered.runtime.stop('service');
  }

  const live = launch('abrupt', { kernelProbe: true });
  try {
    const { pid, guardian } = await callWorker(live);
    const unstarted = path.dirname(configure('unstarted').spec.profilePath);
    fs.writeFileSync(path.join(unstarted, 'ipc.key'), 'synthetic material before guardian startup');
    const retired = path.dirname(configure('interrupted-release').spec.profilePath);
    fs.writeFileSync(path.join(retired, 'ipc.key'), 'synthetic material left during a release');
    const retiredId = path.basename(retired).slice('launch-'.length);
    const receipt = path.join(path.dirname(retired), `released-${retiredId}`);
    // Model a release helper interrupted after publishing the reader-release receipt.
    fs.writeFileSync(receipt, '', { flag: 'wx' });
    const scan = spawnSync(path.join(root, 'atd-sandbox-helper.exe'), ['capsule-recover'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    assert.ifError(scan.error);
    assert.equal(scan.status, 0);
    assert.ok(!fs.existsSync(retired), 'recovery resumes a committed release for the live service');
    assert.ok(!fs.existsSync(receipt), 'recovery retires the receipt after deleting the capsule');
    assert.ok(fs.existsSync(unstarted), 'an active service can still launch the prepared worker');
    assert.ok(fs.existsSync(live.capsulePath), 'recovery cannot delete active IPC or output');
    await callWorker(live);
    fs.writeFileSync(path.join(root, 'unstarted-capsule'), path.basename(unstarted));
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
