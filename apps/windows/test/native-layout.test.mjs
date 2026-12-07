import assert from 'node:assert/strict';
import { createHash, verify } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { readArchive } from '../../../scripts/packaging/addons/archive.mjs';
import { packageRoot } from '../../../scripts/packaging/addons/browser.mjs';
import {
  debugReceiptKey,
  prepareDebugBrowser,
  stageChromeExtension,
  stagePrograms,
} from '../scripts/build.mjs';

const programs = [
  ['atd-shell.exe', 'Atd.exe'],
  ['atd-computer-driver.exe', 'atd-computer-driver.exe'],
  ['atd-chrome-host.exe', 'atd-chrome-host.exe'],
  ['atd-cli-launcher.exe', 'bin/atd.exe'],
  ['atd-sandbox-helper.exe', 'atd-sandbox-helper.exe'],
  ['atd_explorer_ext.dll', 'atd_explorer_ext.dll'],
];
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('stages the computer driver, Chrome host and broker beside Atd and the external CLI under bin', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-windows-layout-'));
  const binaries = path.join(root, 'binaries');
  const layout = path.join(root, 'installation');
  try {
    await mkdir(binaries);
    for (const [name] of programs) await writeFile(path.join(binaries, name), name);
    const { privateKey, publicKey, pin } = debugReceiptKey();
    assert.match(pin, /^[a-f0-9]{128}$/);
    await stagePrograms(binaries, layout, {
      release: false,
      debugProgramsKey: privateKey,
      async signProgram(staged, destination) {
        if (destination === 'Atd.exe') {
          await writeFile(staged, 'atd-shell.exe signed fixture');
        }
      },
    });
    const receipt = await readFile(path.join(layout, 'atd-dev-programs.json'));
    const signature = await readFile(path.join(layout, 'atd-dev-programs.sig'));
    const key = { key: publicKey, dsaEncoding: 'ieee-p1363' };
    assert.equal(signature.length, 64);
    assert.ok(verify('sha256', receipt, key, signature));
    assert.ok(!verify('sha256', Buffer.concat([receipt, Buffer.from(' ')]), key, signature));
    const hashes = JSON.parse(await readFile(path.join(layout, 'atd-dev-programs.json'), 'utf8'));
    for (const [name, location] of programs) {
      const content = location === 'Atd.exe' ? 'atd-shell.exe signed fixture' : name;
      if (['Atd.exe', 'atd-computer-driver.exe', 'atd-chrome-host.exe'].includes(location)) {
        assert.equal(hashes[location], createHash('sha256').update(content).digest('hex'));
      }
      assert.equal(await readFile(path.join(layout, location), 'utf8'), content);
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
    const stamp = await stageChromeExtension(source, layout);
    const build = await readFile(path.join(source, 'build.json'));
    const manifest = await readFile(path.join(source, 'manifest.json'));
    assert.equal(
      stamp,
      digest(`build.json\0${digest(build)}\nmanifest.json\0${digest(manifest)}\n`),
    );
    await writeFile(path.join(source, 'new.js'), 'different build');
    assert.notEqual(await stageChromeExtension(source, layout), stamp);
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

function pe(machine) {
  const fixture = Buffer.alloc(88);
  fixture.writeUInt16LE(0x5a4d, 0);
  fixture.writeUInt32LE(64, 60);
  fixture.writeUInt32LE(0x4550, 64);
  fixture.writeUInt16LE(machine, 68);
  return fixture;
}

test('a Debug receipt binds both architecture-specific add-on bytes and the staged Node image', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-windows-dev-addon-'));
  try {
    const directory = path.join(root, 'addons');
    const binaries = path.join(root, 'binaries');
    const layout = path.join(root, 'install');
    const node = path.join(root, 'node.exe');
    await mkdir(directory);
    await mkdir(binaries);
    const retained = {
      id: 'wps-selection',
      version: 'retained',
      arch: 'x64',
      platform: 'win32',
      size: 10,
      unpackedSize: 15,
      sha256: 'b'.repeat(64),
      urls: ['https://fixture.invalid/wps'],
    };
    await writeFile(
      path.join(directory, 'addons.lock.json'),
      JSON.stringify({
        schemaVersion: 1,
        addons: [retained],
      }),
    );
    for (const arch of ['x64', 'arm64']) {
      const bytes = pe(arch === 'arm64' ? 0xaa64 : 0x8664);
      await writeFile(node, bytes);
      for (const [name] of programs)
        await writeFile(path.join(binaries, name), name === 'atd-shell.exe' ? bytes : name);
      const browser = await prepareDebugBrowser({
        directory,
        arch,
        node,
        payload: {
          id: 'computer-browser',
          version: 'fixture-version',
          entries: { worker: 'worker.mjs' },
          files: [
            { path: 'worker.mjs', data: Buffer.from('synthetic worker') },
            { path: 'node_modules/playwright-core/package.json', data: Buffer.from('{}') },
          ],
        },
      });
      const key = debugReceiptKey();
      await stagePrograms(binaries, layout, {
        release: false,
        debugProgramsKey: key.privateKey,
        browser,
      });
      await browser.activate();
      const lock = JSON.parse(await readFile(path.join(directory, 'addons.lock.json'), 'utf8'));
      assert.deepEqual(
        lock.addons.find(({ id }) => id === retained.id),
        retained,
      );
      const artifact = lock.addons.find(
        (addon) => addon.id === 'computer-browser' && addon.arch === arch,
      );
      const archive = await readFile(fileURLToPath(artifact.urls[0]));
      assert.equal(artifact.platform, 'win32');
      assert.equal(artifact.sha256, digest(archive));
      assert.equal(artifact.size, archive.length);
      assert.equal(lock.addons.length, arch === 'x64' ? 2 : 3);
      const { entries } = readArchive(archive);
      const manifest = JSON.parse(entries[0].data.toString('utf8'));
      assert.equal(manifest.platform, 'win32');
      assert.equal(manifest.arch, arch);
      assert.equal(manifest.entries.worker, 'worker.mjs');
      assert.equal(digest(entries[0].data), browser.manifest);
      assert.equal(
        artifact.unpackedSize,
        entries.reduce((size, entry) => size + entry.data.length, 0),
      );

      const receipt = await readFile(path.join(layout, 'atd-dev-programs.json'));
      const signature = await readFile(path.join(layout, 'atd-dev-programs.sig'));
      assert.ok(
        verify('sha256', receipt, { key: key.publicKey, dsaEncoding: 'ieee-p1363' }, signature),
      );
      const hashes = JSON.parse(receipt);
      assert.equal(hashes['computer-browser/archive'], artifact.sha256);
      assert.equal(hashes['computer-browser/addon.json'], digest(entries[0].data));
      assert.equal(hashes['resources/node/node.exe'], digest(bytes));
      assert.deepEqual(await readFile(path.join(layout, 'resources/node/node.exe')), bytes);

      await stagePrograms(binaries, layout, {
        release: true,
        debugProgramsKey: key.privateKey,
        browser,
      });
      for (const residue of ['atd-dev-programs.json', 'atd-dev-programs.sig'])
        await assert.rejects(readFile(path.join(layout, residue)), { code: 'ENOENT' });

      await assert.rejects(
        stagePrograms(binaries, layout, {
          release: false,
          debugProgramsKey: key.privateKey,
          browser: { ...browser, arch: arch === 'arm64' ? 'x64' : 'arm64' },
        }),
        /must match the Atd architecture/,
      );
      await assert.rejects(readFile(path.join(layout, 'atd-dev-programs.json')), {
        code: 'ENOENT',
      });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the browser packer finds nested package licenses from Windows Rolldown module IDs', () => {
  const packagePath = 'C:/repo/node_modules/.pnpm/pin/node_modules/@scope/worker';
  assert.equal(packageRoot(`${packagePath}/dist/index.js`), packagePath);
  assert.equal(packageRoot(`${packagePath}/dist/index.js`.replaceAll('/', '\\')), packagePath);
  assert.equal(packageRoot('C:/repo/apps/agent-service/dist/computer/worker/server.js'), null);
});
