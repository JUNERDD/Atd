// Run with a checkout containing the published v0.13.0 tag and a built agent service.
// This rehearsal uses the complete released directories, including helper scripts and references.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fingerprintDir } from '../../agent-service/dist/builtins/fingerprint.js';
import { builtinEntry } from '../../agent-service/dist/builtins/manifest.js';
import { reconcileBuiltinSkills } from '../../agent-service/dist/builtins/skills.js';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const source = 'apps/agent-service/product-skills';
const affected = [
  'computer-use',
  'create-app',
  'create-automation',
  'create-command',
  'create-mcp',
  'create-plugin',
  'create-skill',
  'create-subagent',
  'file-loader',
  'generative-ui',
];

test('the Windows skill revision upgrades released copies and preserves user edits across restarts', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-skills-upgrade-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 6 }));
  const archive = path.join(root, 'released.tar');
  execFileSync(
    'git',
    [
      'archive',
      '--format=tar',
      '--output',
      archive,
      'v0.13.0',
      ...affected.map((name) => source + '/' + name),
    ],
    { cwd: repo },
  );
  execFileSync('tar', ['-xf', archive, '-C', root]);
  const old = path.join(root, source);
  const home = path.join(root, 'home');
  const installed = path.join(home, 'skills');
  await mkdir(home);
  await cp(old, installed, { recursive: true });
  const ctx = { atdHome: home, templateRoot: path.join(repo, source) };
  for (const name of affected) {
    const prior = await fingerprintDir(path.join(installed, name));
    assert.ok(
      builtinEntry('skill:' + name).history.includes(prior),
      name + ' needs its released fingerprint',
    );
    assert.notEqual(await fingerprintDir(path.join(ctx.templateRoot, name)), prior, name);
  }
  // With no install record, the release fingerprint must distinguish an untouched copy from edits.
  const personalFile = path.join(installed, 'create-app', 'SKILL.md');
  await appendFile(personalFile, '\nFixture: retain the edited application instructions.\n');
  const before = await readFile(personalFile);
  const first = await reconcileBuiltinSkills(ctx);
  assert.deepEqual(first.diagnostics, []);
  for (const name of affected) {
    const status = first.statuses.get(name);
    assert.equal(status.status, 'current');
    assert.equal(
      await fingerprintDir(path.join(installed, name)),
      await fingerprintDir(path.join(ctx.templateRoot, name)),
    );
    if (name === 'create-app') {
      assert.deepEqual(await readFile(path.join(status.backupPath, 'SKILL.md')), before);
    } else {
      assert.equal(
        status.backupPath,
        undefined,
        'unchanged released copy was unnecessarily backed up: ' + name,
      );
    }
  }

  const state = path.join(home, '.builtins.json');
  const record = await readFile(state);
  const again = await reconcileBuiltinSkills(ctx);
  assert.deepEqual(again, first);
  assert.deepEqual(await readFile(state), record);
  assert.equal((await readdir(path.join(home, 'backups', 'skills'))).length, 1);

  // An edit based on the new version is retained in place on subsequent startup.
  await appendFile(personalFile, '\nFixture: edit made against the current template.\n');
  const retained = await readFile(personalFile);
  const edited = await reconcileBuiltinSkills(ctx);
  assert.deepEqual(edited.diagnostics, []);
  assert.equal(edited.statuses.get('create-app').status, 'modified');
  assert.deepEqual(await readFile(personalFile), retained);
  assert.deepEqual(await readFile(state), record);
  assert.equal((await readdir(path.join(home, 'backups', 'skills'))).length, 1);
});
