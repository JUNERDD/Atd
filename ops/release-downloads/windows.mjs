// Velopack resolves file names relative to an architecture-specific channel URL.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const WINDOWS = ['win-x64', 'win-arm64'];
export const WINDOWS_BINARY_TYPE = 'application/octet-stream';
export const windowsBase = (prefix, channel, arch) =>
  `${prefix}${channel === 'rc' ? 'rc/' : ''}windows/${arch}/`;
export const setupName = (version, arch) => `Atd-${version}-${arch}-Setup.exe`;
export const windowsFeed = (arch) => `releases.${arch}.json`;

export function checkObjectSize(size, name) {
  assert(
    Number.isSafeInteger(size) && size > 0 && size < 512 * 1024 ** 2,
    `${name} must be nonempty and smaller than 512 MiB.`,
  );
}

export function windowsInstallers(version, assets) {
  const found = new Map(assets.map((asset) => [asset.name, asset]));
  const hasWindows = assets.some((asset) =>
    /-win-(?:arm64|x64)(?:-Setup\.exe|\.cat|\.trust\.json|-full\.nupkg)$|^releases\.win-(?:arm64|x64)\.json$/.test(
      asset.name,
    ),
  );
  if (!hasWindows) return [];
  return WINDOWS.map((arch) => {
    const name = setupName(version, arch);
    const setup = found.get(name);
    assert(
      setup && found.has(windowsFeed(arch)),
      `Missing paired Windows installer/feed for ${arch}.`,
    );
    checkObjectSize(setup.size, name);
    assert(/^sha256:[a-f0-9]{64}$/.test(setup.digest), `Missing digest for ${name}.`);
    return {
      arch,
      name,
      size: setup.size,
      sha256: setup.digest.slice(7),
      feedName: windowsFeed(arch),
      contentType: WINDOWS_BINARY_TYPE,
    };
  });
}

async function hashes(file, algorithms) {
  const digests = algorithms.map((a) => createHash(a));
  for await (const chunk of createReadStream(file)) for (const h of digests) h.update(chunk);
  return digests.map((h) => h.digest('hex'));
}

export async function readWindowsChannel({ directory, version, artifact, obtain, rehearsalId }) {
  const { arch, feedName } = artifact;
  const stem = `Atd-${version}-${arch}`;
  async function inspect(name, contentType = WINDOWS_BINARY_TYPE, algorithms = ['sha256']) {
    assert(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name), 'Invalid Windows release file name.');
    const file = join(directory, name);
    if (obtain) await obtain(name, file);
    const info = await stat(file);
    assert(info.isFile(), `Missing file: ${name}`);
    checkObjectSize(info.size, name);
    const [sha256, sha1] = await hashes(file, algorithms);
    return { name, file, size: info.size, sha256, sha1, contentType };
  }
  const inputs = [];
  const feedFile = await inspect(feedName, 'application/json');
  const legacyFile = await inspect(`RELEASES-${arch}`, 'text/plain');
  const trustFile = await inspect(`${stem}.trust.json`, 'application/json');
  const catalog = await inspect(`${stem}.cat`);
  inputs.push(trustFile, catalog);
  const trust = JSON.parse(await readFile(trustFile.file, 'utf8'));
  assert.equal(trust.version, version);
  assert.equal(trust.arch, arch.slice(4));
  assert.equal(trust.packageId, 'Atd');
  assert.equal(trust.flavor, 'release');
  if (rehearsalId === undefined) {
    assert(
      !Object.hasOwn(trust, 'rehearsalId'),
      'Rehearsal trust cannot enter a production channel.',
    );
  } else {
    assert.equal(
      trust.rehearsalId,
      rehearsalId,
      'Signed rehearsal domain differs from the expected run.',
    );
  }
  assert(/^[0-9a-f]{64}$/.test(trust.leafSha256), 'Missing versioned publisher pin.');
  const feed = JSON.parse((await readFile(feedFile.file, 'utf8')).replace(/^\uFEFF/, ''));
  assert(Array.isArray(feed.Assets), 'Missing Velopack Assets.');
  assert(feed.Assets.length <= 100, 'Unexpected number of Velopack assets.');
  const assets = feed.Assets.filter((item) => item.Version === version);
  assert(
    assets.filter((item) => item.Type === 'Full').length === 1 &&
      assets.filter((item) => item.Type === 'Delta').length <= 1,
    'Expected one full package and at most one delta.',
  );
  const legacy = (await readFile(legacyFile.file, 'utf8')).trim().split(/\r?\n/);
  const keep = [];
  const names = new Set();
  for (const item of assets) {
    assert.equal(item.PackageId, 'Atd');
    assert(['Delta', 'Full'].includes(item.Type), 'Invalid Velopack package type.');
    const name = item.FileName;
    assert.equal(name, `${stem}-${item.Type.toLowerCase()}.nupkg`, 'Unexpected package filename.');
    assert(!names.has(name), 'Duplicate Velopack asset.');
    names.add(name);
    const entry = await inspect(name, WINDOWS_BINARY_TYPE, ['sha256', 'sha1']);
    assert.equal(item.Size, entry.size);
    assert.equal(item.SHA256?.toLowerCase(), entry.sha256);
    assert(
      Array.isArray(trust.packages?.[name]) && trust.packages[name].includes(entry.sha256),
      'Package digest differs from the version trust document.',
    );
    const line = legacy.find((line) => line.trim().split(/\s+/)[1] === name);
    assert(
      line && line.trim().toLowerCase() === `${entry.sha1} ${name} ${entry.size}`.toLowerCase(),
      'Invalid legacy Velopack feed member.',
    );
    keep.push(line);
    inputs.push(entry);
  }
  assert.deepEqual(
    Object.keys(trust.packages).sort((a, b) => a.localeCompare(b)),
    [...names].sort((a, b) => a.localeCompare(b)),
    'Unexpected files in signed package list.',
  );
  return {
    inputs,
    feed: JSON.stringify({ ...feed, Assets: assets }) + '\n',
    legacy: keep.join('\n') + '\n',
  };
}
