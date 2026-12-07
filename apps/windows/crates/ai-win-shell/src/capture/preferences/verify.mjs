import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'atd-location-fixture-'));
try {
  await mkdir(join(directory, 'build'));
  const module = (name, url) => `#[path = ${JSON.stringify(fileURLToPath(url))}] pub mod ${name};`;
  const declarations = `
extern crate self as ai_win_core;
pub mod capabilities {
  ${module('arbiter', new URL('../../../../ai-win-core/src/capabilities/arbiter.rs', import.meta.url))}
  pub mod surfaces {
    pub mod capture {
      pub mod preferences {
        ${module('job', new URL('job.rs', import.meta.url))}
        ${module('store', new URL('store.rs', import.meta.url))}
      }
    }
  }
}
`;
  await writeFile(join(directory, 'tests.rs'), declarations);
  await writeFile(
    join(directory, 'Cargo.toml'),
    [
      '[package]',
      'name = "atd-location-fixture"',
      'version = "0.0.0"',
      'edition = "2024"',
      '[lib]',
      'path = "tests.rs"',
      '[dependencies]',
      'serde = { version = "=1.0.229", features = ["derive"] }',
      'serde_json = "=1.0.154"',
      'tempfile = "=3.27.0"',
      '',
    ].join('\n'),
  );
  const result = spawnSync('cargo', ['test', '--offline', '--quiet'], {
    cwd: directory,
    encoding: 'utf8',
    env: { ...process.env, CARGO_TARGET_DIR: join(directory, 'build') },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /5 passed; 0 failed/);
  process.stdout.write(result.stdout);
} finally {
  await rm(directory, { recursive: true, force: true });
}
