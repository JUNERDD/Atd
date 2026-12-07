import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Run in an attended Windows MSVC Developer Command Prompt with cl.exe and Cargo on PATH.
if (process.platform !== 'win32') throw new Error('The blocked PrintWindow fixture needs Windows.');
const fixture = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(fixture, '../../../../../../../..');
const stage = mkdtempSync(path.join(tmpdir(), 'atd-print-supervisor-'));
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = publicKey.export({ format: 'jwk' });
const pin = Buffer.concat([
  Buffer.from(jwk.x, 'base64url'),
  Buffer.from(jwk.y, 'base64url'),
]).toString('hex');

function run(program, args, cwd, env = process.env) {
  const result = spawnSync(program, args, {
    cwd,
    env,
    timeout: program === 'cargo' ? 900_000 : 30_000,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} exited ${result.status}\n${result.stdout}`);
  return result.stdout;
}

try {
  const build = run(
    'cargo',
    [
      'test',
      '--locked',
      '-p',
      'ai-win-shell',
      '--bin',
      'atd-shell',
      '--no-run',
      '--message-format=json',
    ],
    root,
    { ...process.env, ATD_WINDOWS_DEV_PROGRAMS_P256: pin },
  );
  const artifact = build
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .find(
      (frame) =>
        frame.reason === 'compiler-artifact' &&
        frame.profile.test &&
        frame.executable &&
        frame.target.name === 'atd-shell',
    );
  if (!artifact) throw new Error('Missing shell test binary');
  copyFileSync(artifact.executable, path.join(stage, 'Atd.exe'));
  run(
    'cl.exe',
    [
      '/nologo',
      '/std:c++17',
      '/EHsc',
      '/Featd-computer-driver.exe',
      path.join(fixture, 'blocked-print.cpp'),
      'user32.lib',
      'gdi32.lib',
    ],
    stage,
  );
  const hashes = Object.fromEntries(
    ['Atd.exe', 'atd-computer-driver.exe'].map((name) => [
      name,
      createHash('sha256')
        .update(readFileSync(path.join(stage, name)))
        .digest('hex'),
    ]),
  );
  const receipt = Buffer.from(JSON.stringify(hashes));
  writeFileSync(path.join(stage, 'atd-dev-programs.json'), receipt);
  writeFileSync(
    path.join(stage, 'atd-dev-programs.sig'),
    sign('sha256', receipt, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
  );
  const test =
    'capabilities::computer::provider::driver::tests::blocked_print_keeps_lease_until_worker_exit';
  const output = run(path.join(stage, 'Atd.exe'), ['--ignored', '--exact', test], stage);
  process.stdout.write(output);
  if (!output.includes(`test ${test} ... ok`)) throw new Error('Supervisor fixture did not run.');
} finally {
  rmSync(stage, { recursive: true, force: true });
}
