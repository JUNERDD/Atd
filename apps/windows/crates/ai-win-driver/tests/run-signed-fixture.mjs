import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  throw new Error('Run this fixture in an attended Windows session.');
}

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const manifest = process.argv[2] ? resolve(process.argv[2]) : join(root, 'Cargo.toml');
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const { x, y } = publicKey.export({ format: 'jwk' });
const verificationKey = Buffer.concat([Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
const build = spawnSync(
  'cargo',
  [
    'test',
    '--offline',
    '--locked',
    '--manifest-path',
    manifest,
    '-p',
    'ai-win-driver',
    '--test',
    'stdio',
    '--bin',
    'atd-computer-driver',
    '--no-run',
    '--message-format=json',
  ],
  {
    cwd: root,
    env: { ...process.env, ATD_WINDOWS_DEV_PROGRAMS_P256: verificationKey.toString('hex') },
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  },
);
if (build.error) throw build.error;

const programs = new Map();
for (const line of build.stdout.trim().split('\n').filter(Boolean)) {
  const entry = JSON.parse(line);
  if (entry.reason === 'compiler-message' && entry.message.rendered) {
    process.stderr.write(entry.message.rendered);
  }
  if (entry.reason === 'compiler-artifact' && entry.executable) {
    const name =
      entry.target.name === 'atd-computer-driver' && entry.profile.test
        ? 'native-edge-test'
        : entry.target.name;
    programs.set(name, entry.executable);
  }
}
if (build.status !== 0) process.exit(build.status ?? 1);

const directory = mkdtempSync(join(tmpdir(), 'atd-driver-fixture-'));
try {
  const hashes = {};
  for (const [artifact, name] of [
    ['stdio', 'Atd.exe'],
    ['atd-computer-driver', 'atd-computer-driver.exe'],
  ]) {
    const executable = programs.get(artifact);
    if (!executable) throw new Error(`Cargo did not build ${artifact}.`);
    const staged = join(directory, name);
    copyFileSync(executable, staged);
    hashes[name] = createHash('sha256').update(readFileSync(staged)).digest('hex');
  }
  const receipt = Buffer.from(JSON.stringify(hashes));
  writeFileSync(join(directory, 'atd-dev-programs.json'), receipt);
  writeFileSync(
    join(directory, 'atd-dev-programs.sig'),
    sign('sha256', receipt, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
  );
  const nativeTests = new Map([
    ['uia::protection::tests::password_proof_accepts_only_explicit_uia_boolean_metadata', false],
    ['input::edge::tests::native_send_edge_rejects_same_window_focus_and_layout_changes', true],
    [
      'uia::input_watch::tests::ui_only_protection_and_reparent_notifications_invalidate_the_input_generation',
      false,
    ],
  ]);
  const native = programs.get('native-edge-test');
  if (!native) throw new Error('Cargo did not build the Windows native edge fixture.');
  const tests = [
    'scoped_uia_foreground_policy_and_password_refusal',
    'support::semantic_fixture::background_write_requires_bound_protection_without_activation',
    'support::input_fixture::ordinary_edit_cannot_receive_input_under_a_protected_native_ancestor',
    'support::input_fixture::pointer_refuses_a_different_focus_protected_only_by_uia',
    'support::input_fixture::click_failure_distinguishes_cursor_motion_from_a_delivered_first_button',
    'support::input_fixture::foreground_input_stays_bound_to_observed_focus_and_pointer',
    'support::input_fixture::foreground_failure_keeps_activation_and_verifies_previous_window_restoration',
    'support::grants::signed_grants_reject_stale_identity_and_cancel_only_active_request',
  ];
  for (const test of [...nativeTests.keys(), ...tests]) {
    const runner = nativeTests.has(test) ? native : join(directory, 'Atd.exe');
    const args = nativeTests.get(test) === false ? [] : ['--ignored'];
    const fixture = spawnSync(runner, [...args, '--exact', test], {
      cwd: directory,
      timeout: 90_000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    if (fixture.error) throw fixture.error;
    process.stdout.write(fixture.stdout);
    if (fixture.status !== 0) {
      process.exitCode = fixture.status ?? 1;
      break;
    }
    if (!fixture.stdout.includes(`test ${test} ... ok`)) {
      throw new Error(`The signed Windows driver fixture did not run ${test}.`);
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
