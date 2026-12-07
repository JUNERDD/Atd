// Exercise the three user-visible tray paths on a synthetic native dialog boundary.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = new URL('../../', import.meta.url);
async function method(relative, name) {
  const code = await readFile(new URL(relative, source), 'utf8');
  // Compile the entire real impl method. Its closing brace is at the impl item's indentation.
  const match = code.match(
    new RegExp(`^    (?:pub\\([^)]*\\) )?fn ${name}\\([\\s\\S]*?^    }`, 'm'),
  );
  assert.ok(match, `missing production method ${name}`);
  return match[0];
}

test('tray quit, plugin confirmation and error dialogs share the screen-capture arbiter', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-tray-dialog-'));
  try {
    const template = await readFile(new URL('dialogs.rs', import.meta.url), 'utf8');
    const rust = template
      .replace('// QUIT_METHOD', await method('app/module_windows/tray.rs', 'request_quit'))
      .replace('// PLUGIN_METHOD', await method('tray/command.rs', 'confirm_command'))
      .replace('// ERROR_METHOD', await method('tray/actions.rs', 'report_error'));
    const file = path.join(dir, 'fixture.rs');
    const run = path.join(dir, process.platform === 'win32' ? 'suite.exe' : 'suite');
    await writeFile(file, rust);
    for (const [cmd, args] of [
      ['rustc', ['--edition', '2024', '--test', file, '-o', run]],
      [run, []],
    ]) {
      const result = spawnSync(cmd, args, {
        stdio: 'inherit',
        timeout: 60000,
        env: {
          ...process.env,
          ATD_FIXTURE_ARBITER_RS: fileURLToPath(
            new URL('../../ai-win-core/src/capabilities/arbiter.rs', source),
          ),
          ATD_FIXTURE_TRAY_DIALOG_RS: fileURLToPath(
            new URL('app/module_windows/tray/dialog.rs', source),
          ),
        },
      });
      if (result.error) throw result.error;
      assert.equal(result.status, 0);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
