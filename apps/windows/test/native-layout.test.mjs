import assert from 'node:assert/strict';
import { createHash, verify } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { debugReceiptKey, stageChromeExtension, stagePrograms } from '../scripts/build.mjs';

test('stages the computer driver, Chrome host and broker beside Atd and the external CLI under bin', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-windows-layout-'));
  const binaries = path.join(root, 'binaries');
  const layout = path.join(root, 'installation');
  try {
    await mkdir(binaries);
    const members = [
      ['atd-shell.exe', 'Atd.exe'],
      ['atd-computer-driver.exe', 'atd-computer-driver.exe'],
      ['atd-chrome-host.exe', 'atd-chrome-host.exe'],
      ['atd-cli-launcher.exe', 'bin/atd.exe'],
      ['atd-sandbox-helper.exe', 'atd-sandbox-helper.exe'],
    ];
    for (const [name] of members) await writeFile(path.join(binaries, name), name);
    const { privateKey, publicKey, pin } = debugReceiptKey();
    assert.match(pin, /^[a-f0-9]{128}$/);
    await stagePrograms(binaries, layout, { release: false, debugProgramsKey: privateKey });
    const receipt = await readFile(path.join(layout, 'atd-dev-programs.json'));
    const signature = await readFile(path.join(layout, 'atd-dev-programs.sig'));
    const key = { key: publicKey, dsaEncoding: 'ieee-p1363' };
    assert.equal(signature.length, 64);
    assert.ok(verify('sha256', receipt, key, signature));
    assert.ok(!verify('sha256', Buffer.concat([receipt, Buffer.from(' ')]), key, signature));
    const hashes = JSON.parse(await readFile(path.join(layout, 'atd-dev-programs.json'), 'utf8'));
    for (const [name, location] of members) {
      if (['Atd.exe', 'atd-computer-driver.exe', 'atd-chrome-host.exe'].includes(location)) {
        assert.equal(hashes[location], createHash('sha256').update(name).digest('hex'));
      }
      assert.equal(await readFile(path.join(layout, location), 'utf8'), name);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('stages exactly the release extension assets at the native host mirror source', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-extension-layout-'));
  const source = path.join(root, 'release');
  const layout = path.join(root, 'install');
  try {
    await mkdir(source);
    await writeFile(path.join(source, 'manifest.json'), '{"manifest_version":3}');
    await writeFile(path.join(source, 'build.json'), '{"build":"fixture"}');
    await stageChromeExtension(source, layout);
    for (const file of ['manifest.json', 'build.json']) {
      assert.equal(
        await readFile(path.join(layout, 'resources', 'chrome-extension', file), 'utf8'),
        await readFile(path.join(source, file), 'utf8'),
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
