import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtures = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(fixtures, '../../../../../../../..');
const worker = process.argv[2];
if (!worker || path.basename(worker) !== 'worker.mjs')
  throw new Error('Provide the extracted worker.mjs produced by the computer-browser packer.');
const scratch = path.join(root, 'target');
mkdirSync(scratch, { recursive: true });
const dir = mkdtempSync(path.join(scratch, 'm6-selected-fixture-'));
copyFileSync(path.join(root, 'Cargo.lock'), path.join(dir, 'Cargo.lock'));
writeFileSync(
  path.join(dir, 'Cargo.toml'),
  `[package]
name = "m6-selected-session-fixture"
version = "0.1.0"
edition = "2024"
[workspace]
[[test]]
name = "selected_session"
path = ${JSON.stringify(path.join(fixtures, 'selected_session.rs'))}
[dependencies]
base64 = "=0.22.1"
serde_json = "=1.0.154"
futures-util = { version = "=0.3.34", features = ["sink"] }
tokio = { version = "=1.48.0", features = ["macros","net","rt","sync","time"] }
tokio-tungstenite = { version = "=0.28.0", default-features = false, features = ["handshake"] }
`,
);
const child = spawnSync(
  'cargo',
  ['test', '--offline', '--manifest-path', path.join(dir, 'Cargo.toml'), '--', '--test-threads=1'],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      CARGO_TARGET_DIR: path.join(scratch, 'm6-selected-target'),
      ATD_FIXTURE_PACKED_WORKER: path.resolve(worker),
      ATD_FIXTURE_DOCUMENT: path.join(fixtures, 'selected-document.mjs'),
    },
  },
);
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
