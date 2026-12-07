import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { stagePrograms } from '../scripts/build.mjs';

test('stages the broker beside the shell and the external plugin CLI under bin', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-windows-layout-'));
  const binaries = path.join(root, 'binaries');
  const layout = path.join(root, 'installation');
  try {
    await mkdir(binaries);
    const members = [
      ['atd-shell.exe', 'Atd.exe'],
      ['atd-cli-launcher.exe', 'bin/atd.exe'],
      ['atd-sandbox-helper.exe', 'atd-sandbox-helper.exe'],
    ];
    for (const [name] of members) await writeFile(path.join(binaries, name), name);
    await stagePrograms(binaries, layout);
    for (const [name, location] of members) {
      assert.equal(await readFile(path.join(layout, location), 'utf8'), name);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
