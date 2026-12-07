import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runner = new URL('../../../scripts/test-local-app-data.mjs', import.meta.url);

test('the Windows test runner isolates Node test files and removes profiles after either result', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-test-profile-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = path.join(root, 'configured-profile');
  const receipt = path.join(root, 'profiles.jsonl');
  const platform = path.join(root, 'platform.cjs');
  const first = path.join(root, 'first.test.mjs');
  const second = path.join(root, 'second.test.mjs');
  const direct = path.join(root, 'direct.mjs');
  await mkdir(original);
  await writeFile(path.join(original, 'untouched'), 'fixture');
  // Exercises the profile runner's Windows branch on hosts without the helper or its Win32 APIs.
  await writeFile(platform, "Object.defineProperty(process, 'platform', { value: 'win32' });");
  const worker = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { test } from 'node:test';
    test('write in the temporary profile', () => {
      const profile = process.env.LOCALAPPDATA;
      assert.notEqual(profile, ${JSON.stringify(original)});
      fs.writeFileSync(path.join(profile, 'launch-stub'), 'fixture');
      fs.appendFileSync(${JSON.stringify(receipt)}, JSON.stringify(profile) + '\\n');
    });
  `;
  await writeFile(first, worker);
  await writeFile(
    second,
    worker +
      "\ntest('inject a failure', () => assert.notEqual(process.env.ATD_TEST_EXPECT_FAILURE, '1'));",
  );
  await writeFile(direct, `import ${JSON.stringify(runner.href)};\n` + worker);
  const inherited = { ...process.env };
  delete inherited.NODE_TEST_CONTEXT;
  delete inherited.ATD_WINDOWS_TEST_LOCAL_APP_DATA_GROUP;
  const env = {
    ...inherited,
    LOCALAPPDATA: original,
    TMP: root,
    TEMP: root,
    TMPDIR: root,
    NODE_OPTIONS: `--import ${pathToFileURL(platform).href}`,
  };
  for (const [args, count, expectFailure] of [
    [[fileURLToPath(runner), first, second], 2, false],
    [[fileURLToPath(runner), first, second], 2, true],
    [[direct], 1, false],
  ] as const) {
    await writeFile(receipt, '');
    const child = spawnSync(process.execPath, args, {
      cwd: root,
      env: { ...env, ATD_TEST_EXPECT_FAILURE: expectFailure ? '1' : '0' },
      stdio: 'ignore',
    });
    assert.ifError(child.error);
    assert.equal(child.status, expectFailure ? 1 : 0);
    assert.equal(
      new Set(
        (await readFile(receipt, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)),
      ).size,
      count,
    );
    assert.deepEqual(await readdir(original), ['untouched']);
    assert.ok(!(await readdir(root)).some((name) => name.startsWith('atd-windows-tests-')));
  }
});
