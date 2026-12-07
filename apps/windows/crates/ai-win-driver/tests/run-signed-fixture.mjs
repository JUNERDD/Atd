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
    programs.set(entry.target.name, entry.executable);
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
  const test = 'scoped_uia_foreground_policy_and_password_refusal';
  const fixture = spawnSync(join(directory, 'Atd.exe'), ['--ignored', '--exact', test], {
    cwd: directory,
    timeout: 90_000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (fixture.error) throw fixture.error;
  process.stdout.write(fixture.stdout);
  if (fixture.status === 0 && !fixture.stdout.includes(`test ${test} ... ok`)) {
    throw new Error('The signed Windows driver fixture did not run.');
  }
  process.exitCode = fixture.status ?? 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
