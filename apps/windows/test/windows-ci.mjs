import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prepareRipgrep } from '../packaging/release/ripgrep.mjs';
import { repo, run } from '../packaging/release/tools.mjs';

if (process.platform !== 'win32') process.exit(0);

const isolated = process.env.ATD_WINDOWS_ISOLATED_TESTS === '1';
const packages = [
  ['@atd/agent-contracts', 4, 0],
  ['@atd/plugin-kit', 147, 2],
  ['@atd/app-kit', 20, 2],
  ['@atd/agent-service', 550, 9],
];
const positiveNativeTests = new Map([
  [
    '@atd/app-kit',
    [
      'Windows denied and public-internet sandbox profiles pass the startup probes',
      'Windows app and plugin build with native TypeScript, Rolldown and the npm installer',
      'Windows runtime transports Unicode, large IPC frames and separate stdout/stderr',
      'Windows Job reaps the runtime and capsule after abrupt owner exit',
    ],
  ],
  [
    '@atd/agent-service',
    [
      'Windows service owner outlives helper preparation, excludes contenders, and releases on service death',
      'Windows Credential Manager holds only two fixed keys per profile with real vault I/O',
      'Windows tokens inherit a current-user-only DACL on a temporary data root',
    ],
  ],
]);

function pnpmOutput(args) {
  return new Promise((resolve, reject) => {
    const pnpm = process.env.npm_execpath;
    if (!pnpm) throw new Error('Run the Windows checks through pnpm.');
    const child = spawn(process.execPath, [pnpm, ...args], {
      cwd: repo,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: '0', NODE_DISABLE_COLORS: '1' },
    });
    let transcript = '';
    child.stdout.setEncoding('utf8').on('data', (line) => {
      process.stdout.write(line);
      transcript += line;
    });
    child.stderr.setEncoding('utf8').on('data', (line) => {
      process.stderr.write(line);
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve(transcript);
      else reject(new Error(`Windows package tests exited with ${signal ?? code}`));
    });
  });
}

async function verifyM2() {
  const results = await pnpmOutput([
    'exec',
    'turbo',
    'run',
    'test',
    '--force',
    '--concurrency=1',
    '--log-order=grouped',
    '--env-mode=loose',
    '--output-logs=full',
    ...packages.map(([name]) => `--filter=${name}`),
  ]);
  // Node's spec reporter gives one total plus an explicit skipped count. Vitest also
  // emits total and skipped together. Parse the package-prefixed output individually.
  for (const [name, minimumPassed, maxSkipped] of packages) {
    const lines = results.split(/\r?\n/).filter((line) => line.startsWith(`${name}:test:`));
    const result = lines.join('\n');
    const nodePassed = result.match(/ℹ pass (\d+)/)?.[1];
    const nodeSkipped = result.match(/ℹ skipped (\d+)/)?.[1];
    const vitest = result.match(/Tests\s+(\d+) passed(?:\s+\|\s+(\d+) skipped)?/);
    const passed = Number(nodePassed ?? vitest?.[1] ?? 0);
    const skipped = Number(nodeSkipped ?? vitest?.[2] ?? 0);
    if (passed < minimumPassed || skipped > maxSkipped)
      throw new Error(
        `${name}: ${passed} passed and ${skipped} skipped (expected ≥${minimumPassed} passed, ≤${maxSkipped} skipped).`,
      );
    for (const test of positiveNativeTests.get(name) ?? []) {
      if (!lines.some((line) => line.includes(`✔ ${test} `)))
        throw new Error(`Missing passing native test: ${test}`);
    }
    console.log(`Windows M2 ${name}: ${passed} passed, ${skipped} skipped (limit ${maxSkipped}).`);
  }
}

async function nativeTest(packageName, target, args, passed, ignored, targetKind = '--test') {
  const selection = targetKind === '--lib' ? ['--lib'] : [targetKind, target];
  const result = await run(
    'cargo.exe',
    ['test', '--locked', '-p', packageName, ...selection, '--', ...args, '--nocapture'],
    { capture: true },
  );
  process.stdout.write(result);
  const match = result.match(/test result: ok\. (\d+) passed; 0 failed; (\d+) ignored/);
  if (!match || Number(match[1]) < passed || Number(match[2]) !== ignored)
    throw new Error(`The ${target} fixture did not meet its native test/skip gate.`);
}

const work = await mkdtemp(path.join(tmpdir(), 'atd-windows-release-ci-'));
try {
  const rg = await prepareRipgrep(path.join(work, 'tools'));
  process.env.PATH = `${rg}${path.delimiter}${process.env.PATH}`;
  await run(process.execPath, ['apps/agent-service/scripts/ensure-windows-helper.mjs']);
  await run('rg.exe', ['--version']);
  await verifyM2();
  if (isolated) {
    await nativeTest('ai-win-chrome-host', 'cli', [], 2, 1);
    await nativeTest(
      'ai-win-chrome-host',
      'cli',
      ['--ignored', '--exact', 'no_windows_listener_is_unavailable_with_an_origin'],
      1,
      0,
    );
    await nativeTest('ai-win-chrome-host', 'browser_stdio', [], 1, 1);
    await nativeTest('ai-win-chrome-host', 'relay_lifecycle', [], 4, 1);
    await nativeTest('ai-win-chrome-host', 'windows_pipe', [], 3, 0);
    await nativeTest('ai-win-sandbox-helper', 'windows_jobs', [], 1, 1);
    await nativeTest(
      'ai-win-shell',
      'atd-shell',
      ['--exact', 'updater::handoff::tests::verified_handles_survive_originating_process'],
      1,
      0,
      '--bin',
    );
    await nativeTest(
      'ai-win-shell',
      'atd-shell',
      ['--exact', 'updater::handoff::tests::empty_directory_handle_alone_denies_rename_until_drop'],
      1,
      0,
      '--bin',
    );
    for (const test of [
      'result_file::tests::publishes_one_complete_terminal_record_by_held_handle',
      'observer_result::tests::reports_exact_sdk_exit_before_considering_the_installed_image',
    ]) {
      await nativeTest('ai-win-shell', test, ['--exact', test], 1, 0, '--lib');
    }
  }
  for (const phase of ['prepare', 'build']) {
    await run(process.execPath, [
      'apps/windows/scripts/build-installer.mjs',
      '--phase',
      phase,
      '--work-dir',
      path.join(work, 'check'),
      '--unsigned',
    ]);
  }
  await run('cargo.exe', [
    'build',
    '--locked',
    '-p',
    'ai-win-shell',
    '--features',
    'win11-widgets-board',
  ]);
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
}
if (!isolated) {
  console.log(
    'Process-level host and isolated installer gates require a disposable Windows account.',
  );
}
console.log(
  'Attended Windows gates remain: synthetic signed driver input/UIA, capture consent, Explorer right click, Win+W, and cold Toast activation.',
);
