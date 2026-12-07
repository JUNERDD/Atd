import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

function modulePath(name) {
  return JSON.stringify(fileURLToPath(new URL(name, import.meta.url)).replaceAll('\\', '/'));
}

function checked(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', timeout: 25_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
}

test('standard Edit consent, preflight, delivery and input lease guards', async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'atd-write-edit-'));
  try {
    const fixture = path.join(scratch, 'fixture.rs');
    const runner = path.join(scratch, process.platform === 'win32' ? 'fixture.exe' : 'fixture');
    await writeFile(
      fixture,
      [
        'extern crate self as ai_win_core;',
        'mod capabilities {',
        '    #[path = ' +
          modulePath('../../../../ai-win-core/src/capabilities/arbiter.rs') +
          '] pub mod arbiter;',
        '    mod surfaces {',
        '        mod selection {',
        '            #[path = ' + modulePath('../failure.rs') + '] mod failure;',
        '            use failure::Failure;',
        '            mod target {',
        '                use super::Failure;',
        '                #[path = ' +
          modulePath('../target/style_read.rs') +
          '] pub(super) mod style_read;',
        '            }',
        '            mod worker {',
        '                pub(super) type Gate = std::sync::Arc<dyn Fn() -> bool + Send + Sync>;',
        '                pub(super) const TIMEOUT: std::time::Duration = std::time::Duration::from_millis(750);',
        '            }',
        '            mod write_target {',
        '                use super::Failure;',
        '                use position::Position;',
        '                #[path = ' + modulePath('../write_target/position.rs') + '] mod position;',
        '                #[path = ' + modulePath('../write_target/progress.rs') + '] mod progress;',
        '                #[path = ' + modulePath('../write_target/text.rs') + '] mod text;',
        '                #[path = ' + modulePath('../write_target/press.rs') + '] mod press;',
        '                pub(super) use press::PressField;',
        '                pub(super) use progress::{Check, Progress};',
        '            }',
        '            mod writeback {',
        '                #[path = ' +
          modulePath('../writeback/apply.rs') +
          '] pub(super) mod apply;',
        '                #[path = ' + modulePath('../writeback/job_gate.rs') + '] mod job_gate;',
        '                #[path = ' +
          modulePath('../writeback/consent_gate.rs') +
          '] pub(super) mod consent_gate;',
        '            }',
        '        }',
        '    }',
        '}',
      ].join('\n'),
    );
    checked('rustc', ['--edition', '2024', '--test', fixture, '-o', runner]);
    checked(runner, []);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
