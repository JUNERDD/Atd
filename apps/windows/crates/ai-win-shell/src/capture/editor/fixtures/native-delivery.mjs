import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const shell = new URL('../../../', import.meta.url);
const delivery = new URL('app/module_windows/capture_delivery/', shell);
const core = new URL('../../ai-win-core/', shell);
const repository = new URL('../../../../../', shell);
const service = new URL('apps/agent-service/', repository);

test(
  'production recovery file, protocol, paint and receipt models',
  { skip: process.platform === 'win32' },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'atd-recovery-model-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    // Lay out an isolated crate using the production files verbatim so rustc resolves
    // the same nested modules as the Windows shell.
    const modules = ['file', 'model', 'receipt', 'reservation'];
    await mkdir(join(directory, 'app'));
    await cp(new URL('file/', delivery), join(directory, 'app', 'file'), { recursive: true });
    await Promise.all(
      modules.map((name) =>
        cp(new URL(name + '.rs', delivery), join(directory, 'app', name + '.rs')),
      ),
    );
    await writeFile(
      join(directory, 'app.rs'),
      modules.map((name) => 'mod ' + name + ';').join('\n'),
    );
    await writeFile(join(directory, 'tests.rs'), '#[cfg(test)] mod app;\n');
    await writeFile(
      join(directory, 'Cargo.toml'),
      [
        '[package]',
        'name = "atd-test-capture-recovery"',
        'version = "0.0.0"',
        'edition = "2024"',
        '[lib]',
        'path = "tests.rs"',
        '[dependencies]',
        `ai-win-core = { path = ${JSON.stringify(fileURLToPath(core))} }`,
        'tempfile = "=3.27.0"',
        'serde_json = "=1.0.154"',
        '',
      ].join('\n'),
    );

    const result = spawnSync(
      'cargo',
      ['test', '--offline', '--quiet', '--manifest-path', join(directory, 'Cargo.toml')],
      {
        cwd: fileURLToPath(repository),
        encoding: 'utf8',
        env: { ...process.env, CARGO_TARGET_DIR: join(directory, 'target') },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /12 passed; 0 failed/);
    t.diagnostic(result.stdout.trim());
  },
);

test(
  'attachment edge and non-capacity retry through the real local service',
  { timeout: 120_000 },
  async (t) => {
    const starting = import(new URL('test/service-harness.ts', service)).then(
      ({ startTestService }) => startTestService(),
    );
    const preparing = mkdtemp(join(tmpdir(), 'atd-recovery-service-'));
    t.after(async () => {
      const [harness, directory] = await Promise.allSettled([starting, preparing]);
      if (harness.status === 'fulfilled') await harness.value.stop();
      if (directory.status === 'fulfilled') {
        await rm(directory.value, { recursive: true, force: true });
      }
    });
    const [harness, directory] = await Promise.all([starting, preparing]);

    const maximum = 64 * 1024 * 1024;
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000002000000020', 'hex');
    const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
    const exact = join(directory, 'exact.png');
    const tooLarge = join(directory, 'above.mp4');
    const retry = join(directory, 'retry.png');
    await writeFile(exact, png);
    await truncate(exact, maximum);
    await writeFile(tooLarge, mp4);
    await truncate(tooLarge, maximum + 1);

    async function importPath(path) {
      const response = await harness.call('/v1/resources/import', {
        method: 'POST',
        body: JSON.stringify({ paths: [path] }),
      });
      assert.equal(response.status, 200);
      return response.json();
    }

    const success = await importPath(exact);
    assert.deepEqual(success.failures, []);
    assert.equal(success.imported.length, 1);
    assert.equal(success.imported[0].resource.size, maximum);
    assert.equal(success.imported[0].resource.name, 'exact.png');

    const capacity = await importPath(tooLarge);
    assert.deepEqual(capacity.imported, []);
    assert.deepEqual(
      capacity.failures.map(({ reason }) => reason),
      ['tooLarge'],
    );

    const absent = await importPath(retry);
    assert.deepEqual(absent.imported, []);
    assert.deepEqual(
      absent.failures.map(({ reason }) => reason),
      ['missing'],
    );

    await writeFile(retry, png);
    const retried = await importPath(retry);
    assert.deepEqual(retried.failures, []);
    assert.equal(retried.imported.length, 1);
    assert.equal(retried.imported[0].resource.size, png.length);
  },
);
