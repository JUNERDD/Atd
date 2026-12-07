// The Rust runner links the real delivery transition methods and first-paint receipt.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const modules = new URL('../../../app/module_windows/', import.meta.url);
function method(source, name) {
  const match = source.match(
    new RegExp('^    (?:pub\\([^)]*\\) )?fn ' + name + '\\([\\s\\S]*?^    }', 'm'),
  );
  assert.ok(match, 'Missing production method ' + name);
  return match[0];
}

test('result card retry retains the original import and stops when its binding expires', async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'atd-preview-retry-'));
  try {
    const [delivery, binding] = await Promise.all(
      ['capture_delivery.rs', 'import_binding.rs'].map((file) =>
        readFile(new URL(file, modules), 'utf8'),
      ),
    );
    const nativeModule = (name, file) => {
      const absolute = fileURLToPath(new URL(file, modules)).replaceAll('\\', '/');
      return '#[path=' + JSON.stringify(absolute) + '] mod ' + name + ';';
    };
    const code = [
      'mod app {',
      nativeModule('first_paint', 'capture_delivery/first_paint.rs'),
      nativeModule('preview', 'capture_delivery/preview.rs'),
      'impl Delivery {',
      ...['start', 'advance_import', 'current', 'authorized'].map((name) => method(delivery, name)),
      '}',
      'impl Binding {',
      ...['active', 'current'].map((name) => method(binding, name)),
      '}',
      'include!(env!("ATD_PREVIEW_FIXTURE"));',
      '}',
    ].join('\n');
    const source = path.join(scratch, 'main.rs');
    const binary = path.join(scratch, process.platform === 'win32' ? 'preview.exe' : 'preview');
    await writeFile(source, code);
    for (const [command, args] of [
      ['rustc', ['--edition', '2024', '--test', source, '-o', binary]],
      [binary, []],
    ]) {
      const result = spawnSync(command, args, {
        stdio: 'inherit',
        timeout: 30000,
        env: {
          ...process.env,
          ATD_PREVIEW_FIXTURE: fileURLToPath(new URL('preview-retry.rs', import.meta.url)),
          ATD_PREVIEW_SCRATCH: scratch,
        },
      });
      if (result.error) throw result.error;
      assert.equal(result.status, 0);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
