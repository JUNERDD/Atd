import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { archiveName, releaseUrls } from '../../../scripts/packaging/addons/layout.mjs';
import { IMMUTABLE_CACHE, verifyDelivery } from '../delivery.mjs';
import { baseVersion, plan, rehearsalPrefix } from '../windows-rehearsal.mjs';
import { checkObjectSize, WINDOWS } from '../windows.mjs';

const cli = fileURLToPath(new URL('../mirror.mjs', import.meta.url));
const digest = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex');
const origin = 'http://127.0.0.1';
async function fixture(t, win, version = '1.2.3', deltaBaseVersion, rehearsalId) {
  const directory = await mkdtemp(path.join(tmpdir(), 'atd-mirror-format-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const write = (name, data) =>
    writeFile(path.join(directory, name), typeof data === 'string' ? data : JSON.stringify(data));
  const artifacts = [];
  for (const [arch, feed] of [
    ['arm64', 'appcast.xml'],
    ['x64', 'appcast-x64.xml'],
  ]) {
    const dmg = `Atd-${version}-${arch}.dmg`;
    await write(dmg, dmg);
    artifacts.push({ arch, dmg, feed, size: dmg.length, sha256: digest(dmg) });
    await write(
      feed,
      `<item>${arch === 'arm64' ? '<sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>' : ''}<sparkle:minimumSystemVersion>15</sparkle:minimumSystemVersion><enclosure url="https://github.com/JUNERDD/Atd/releases/download/v${version}/${dmg}" length="${dmg.length}" sparkle:shortVersionString="${version}" sparkle:version="${version}"/></item>`,
    );
  }
  await write('manifest.json', { marketingVersion: version, buildVersion: version, artifacts });
  for (const arch of win ? WINDOWS : []) {
    const stem = `Atd-${version}-${arch}`;
    await write(stem + '-Setup.exe', 'setup');
    const packages = {},
      Assets = [],
      legacy = [];
    for (const Type of ['Full', 'Delta']) {
      const FileName = stem + '-' + Type.toLowerCase() + '.nupkg';
      await write(FileName, FileName);
      packages[FileName] = [digest(FileName)];
      Assets.push({
        PackageId: 'Atd',
        Version: version,
        Type,
        FileName,
        Size: FileName.length,
        SHA256: digest(FileName),
      });
      legacy.push(`${digest(FileName, 'sha1')} ${FileName} ${FileName.length}`);
    }
    await write('releases.' + arch + '.json', { Assets });
    await write('RELEASES-' + arch, legacy.join('\n'));
    await write(stem + '.cat', 'fixture catalog bytes');
    await write(stem + '.trust.json', {
      packageId: 'Atd',
      version,
      arch: arch.slice(4),
      flavor: 'release',
      deltaBaseVersion,
      rehearsalId,
      packages,
      leafSha256: digest('fixture publisher'),
    });
  }
  for (const key of win ? ['darwin-x64', ...WINDOWS] : ['old-x64']) {
    const [platform, arch] = key.split('-');
    const addons = [];
    for (const id of ['computer-browser', 'wps-selection']) {
      const bytes = key + '-' + id;
      const entry = {
        id,
        version: '1.2.0',
        arch,
        sha256: digest(bytes),
        size: bytes.length,
        unpackedSize: 100,
      };
      if (platform !== 'old') entry.platform = platform === 'win' ? 'win32' : 'darwin';
      entry.urls = releaseUrls(entry, version);
      await write(archiveName(entry), bytes);
      addons.push(entry);
    }
    const name =
      platform === 'old'
        ? 'addons-x64.lock.json'
        : `addons-${addons[0].platform}-${arch}.lock.json`;
    await write(name, { schemaVersion: 1, addons });
  }
  return directory;
}
function run(directory, channel = 'stable') {
  return spawnSync(
    process.execPath,
    [
      cli,
      '--source-dir',
      directory,
      '--channel',
      channel,
      '--bucket',
      'atd-fixture',
      '--base-url',
      origin,
      '--dry-run',
    ],
    { encoding: 'utf8' },
  );
}
for (const win of [false, true])
  test(
    win
      ? 'Mac and Windows releases retain all installer links and distinct feeds'
      : 'legacy Mac manifest and platform-less add-ons remain readable',
    async (t) => {
      const dir = await fixture(t, win);
      for (const channel of ['stable', 'rc']) {
        const result = run(dir, channel);
        assert.equal(result.status, 0, result.stderr);
        const [manifest, locks] = result.stdout.trim().split('\n').map(JSON.parse);
        assert.equal(locks.addons.length, win ? 6 : 2);
        const apple = manifest.architectures.arm64;
        for (const key of ['version', 'sha256', 'bytes', 'url'])
          assert.equal(manifest[key], apple[key]);
        assert.equal(apple.feed, channel === 'stable' ? origin + '/appcast.xml' : undefined);
        assert.equal(
          manifest.architectures.x64.feed,
          channel === 'stable' ? origin + '/appcast-x64.xml' : undefined,
        );
        for (const arch of WINDOWS) {
          const item = manifest.architectures[arch];
          if (!win) {
            assert.equal(item, undefined);
            continue;
          }
          assert.equal(
            item.latest,
            `${origin}/${channel === 'rc' ? 'rc' : 'latest'}/Atd-${arch}-Setup.exe`,
          );
          assert.equal(
            item.feed,
            `${origin}/${channel === 'rc' ? 'rc/' : ''}windows/${arch}/releases.${arch}.json`,
          );
        }
      }
    },
  );
test('a corrupt package and a partial architecture fail during offline preparation', async (t) => {
  const dir = await fixture(t, true);
  const target = path.join(dir, 'Atd-1.2.3-win-x64-full.nupkg');
  const original = await readFile(target);
  await writeFile(target, Buffer.alloc(original.length));
  assert.notEqual(run(dir).status, 0);
  await writeFile(target, original);
  await rm(path.join(dir, 'Atd-1.2.3-win-arm64-Setup.exe'));
  assert.match(run(dir).stderr, /Missing paired Windows installer/);
});
test('CDN size boundary excludes a 512 MiB object', () => {
  checkObjectSize(512 * 1024 ** 2 - 1, 'fixture');
  for (const size of [0, 512 * 1024 ** 2, 512 * 1024 ** 2 + 1])
    assert.throws(() => checkObjectSize(size, 'fixture'));
});

test('a rehearsal isolates its feeds and binds both target deltas to the installed release', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-tested-prefix-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  for (const [stage, version, previous] of [
    ['base', '1.2.2'],
    ['target', '1.2.3', '1.2.2'],
  ]) {
    const src = await fixture(t, true, version, previous, '981-2');
    await mkdir(path.join(root, stage));
    for (const arch of WINDOWS) await cp(src, path.join(root, stage, arch), { recursive: true });
  }
  await assert.rejects(plan(root, '1.2.2', '1.2.3', '981-3'), /domain differs/);
  const ready = await plan(root, '1.2.2', '1.2.3', '981-2');
  assert.equal(ready.feeds.length, 4);
  const keys = [...ready.feeds, ...ready.objects].map((item) => item.key);
  assert.ok(keys.every((key) => key.startsWith('rehearsal/981-2/windows/win-')));
  assert.equal(new Set(keys).size, keys.length);
  for (const invalid of ['', '../latest', '981-2/../rc', '0-2', '981-0', '98.1-2']) {
    assert.throws(() => rehearsalPrefix(invalid));
  }
  assert.equal(baseVersion('1.2.3-rc.2', ['v1.2.3-rc.1', 'v1.2.2', 'v1.2.3']), '1.2.3-rc.1');
  assert.throws(() => baseVersion('1.2.3-rc.1', ['v1.2.2', 'v1.2.3']));
  const file = path.join(root, 'target', 'win-arm64', 'Atd-1.2.3-win-arm64.trust.json');
  const trust = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...trust, deltaBaseVersion: '1.2.1' }));
  await assert.rejects(plan(root, '1.2.2', '1.2.3', '981-2'), /signed rehearsal base/);
});

test('verifyDelivery requests identity encoding so compressed JSON responses keep Content-Length', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-delivery-identity-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const name = 'Atd-1.2.3-win-x64.trust.json';
  const payload = Buffer.from(
    JSON.stringify({
      packageId: 'Atd',
      version: '1.2.3',
      arch: 'x64',
      packages: { 'Atd-1.2.3-win-x64-full.nupkg': [digest('pkg')] },
    }),
  );
  const file = path.join(dir, name);
  await writeFile(file, payload);
  const artifact = {
    name,
    file,
    size: payload.length,
    sha256: digest(payload),
    contentType: 'application/json',
  };
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({
      method: req.method,
      acceptEncoding: req.headers['accept-encoding'],
      range: req.headers.range,
    });
    const common = {
      'Content-Type': 'application/json',
      'Cache-Control': IMMUTABLE_CACHE,
      'Content-Disposition': `attachment; filename="${name}"`,
    };
    if (req.headers['accept-encoding'] !== 'identity') {
      res.writeHead(200, { ...common, 'Content-Encoding': 'br', 'Transfer-Encoding': 'chunked' });
      res.end(req.method === 'HEAD' ? undefined : brotliCompressSync(payload));
      return;
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...common, 'Content-Length': String(payload.length) });
      res.end();
      return;
    }
    const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
    if (match) {
      const start = Number(match[1]);
      const end = Number(match[2]);
      const slice = payload.subarray(start, end + 1);
      res.writeHead(206, {
        ...common,
        'Content-Range': `bytes ${start}-${end}/${payload.length}`,
        'Content-Length': String(slice.length),
      });
      res.end(slice);
      return;
    }
    res.writeHead(200, { ...common, 'Content-Length': String(payload.length) });
    res.end(payload);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = new URL(`http://127.0.0.1:${server.address().port}/windows/win-x64/${name}`);

  // Confirm default fetch omits Content-Length and receives br compression on HEAD.
  const compressed = await fetch(url, { method: 'HEAD' });
  assert.equal(compressed.headers.get('content-encoding'), 'br');
  assert.equal(compressed.headers.get('content-length'), null);
  requests.length = 0;

  await verifyDelivery({ url, artifact, cacheControl: IMMUTABLE_CACHE, full: true });
  assert.equal(requests.length, 3);
  assert.ok(requests.every((entry) => entry.acceptEncoding === 'identity'));
  assert.equal(requests[0].method, 'HEAD');
  assert.equal(requests[1].range, `bytes=0-${payload.length - 1}`);
  assert.equal(requests[2].method, 'GET');
});
