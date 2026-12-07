import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('real selection service stages and worker with synthetic blocking dependencies', async () => {
  const local = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(local, '../../../../../../..');
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-async-selection-'));
  try {
    const modules = path.join(dir, 'src/capabilities/surfaces');
    await mkdir(modules, { recursive: true });
    await cp(path.join(local, 'async-service/lib.rs'), path.join(dir, 'src/lib.rs'));
    await cp(path.join(local, 'async-service/selection.rs'), path.join(modules, 'selection.rs'));
    const member = path.resolve(local, '../../app/module_windows/panel_read.rs');
    await mkdir(path.join(modules, 'selection'), { recursive: true });
    await cp(member, path.join(modules, 'selection/panel_read.rs'));
    for (const entry of [
      'failure.rs',
      'worker.rs',
      'worker/tests.rs',
      'fixtures/native-consent-cancel.rs',
      'service.rs',
      'service/pending.rs',
      'service/pending/tests.rs',
    ]) {
      const dest = path.join(modules, 'selection', entry);
      await mkdir(path.dirname(dest), { recursive: true });
      await cp(path.join(local, '..', entry), dest);
    }
    const core = path.join(root, 'apps/windows/crates/ai-win-core');
    const manifest = await readFile(path.join(core, 'Cargo.toml'), 'utf8');
    const serde = manifest.match(/^serde_json = .*version = "(=[^"]+)"/m);
    assert.ok(serde, 'expected exact workspace JSON version');
    await writeFile(
      path.join(dir, 'Cargo.toml'),
      [
        '[workspace]',
        '[package]',
        'name="atd-selection-service-fixture"',
        'version="0.0.0"',
        'edition="2024"',
        "[target.'cfg(windows)'.dependencies]",
        'native-windows={package="windows",version="=0.62.2",features=["Win32_Foundation","Win32_UI_WindowsAndMessaging"]}',
        '[dependencies]',
        `ai-win-core={path=${JSON.stringify(core)}}`,
        `serde_json="${serde[1]}"`,
      ].join('\n'),
    );
    const result = spawnSync(
      'cargo',
      [
        'test',
        '--offline',
        '--manifest-path',
        path.join(dir, 'Cargo.toml'),
        '--lib',
        '--',
        '--test-threads=1',
      ],
      {
        cwd: root,
        stdio: 'inherit',
        timeout: 360000,
        env: {
          ...process.env,
          CARGO_TARGET_DIR:
            process.env.CARGO_TARGET_DIR ?? path.join(root, 'target', 'selection-fixture'),
        },
      },
    );
    if (result.error) throw result.error;
    assert.equal(result.status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
