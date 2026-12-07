import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

function source(relative) {
  return JSON.stringify(fileURLToPath(new URL(relative, import.meta.url)).replaceAll('\\', '/'));
}

function checked(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', timeout: 25_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
}

test('selection ancestry and hung-drop recovery use the production models', async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'atd-selection-models-'));
  try {
    const model = path.join(scratch, 'fixture.rs');
    const runner = path.join(scratch, process.platform === 'win32' ? 'fixture.exe' : 'fixture');
    await writeFile(
      model,
      `
mod capabilities {
    mod surfaces {
        mod selection {
            enum Failure { Protected, TargetChanged }
            mod ancestry {
                use super::Failure;
                #[path = ${source('../ancestry/model.rs')}]
                mod model;
            }
        }
    }
}
mod queue {
    #[path = ${source('../promised_drop/queue/budget.rs')}]
    mod budget;
}
`,
    );
    checked('rustc', ['--edition', '2024', '--test', model, '-o', runner]);
    checked(runner, []);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
