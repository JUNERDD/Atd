// Velopack resolves file names relative to an architecture-specific channel URL.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assetNames,
  checkAssetSize,
  validateFeed,
  validateTrustDocument,
  windowsChannelPath,
  windowsChannels,
  windowsFeedName,
} from '../../apps/windows/packaging/release/identity.mjs';

export const WINDOWS = windowsChannels;
export const WINDOWS_BINARY_TYPE = 'application/octet-stream';
export const windowsBase = (prefix, channel, arch) =>
  `${prefix}${windowsChannelPath(arch, channel === 'rc')}/`;
export const setupName = (version, arch) => assetNames(version, arch.slice(4)).setup;
export const windowsFeed = windowsFeedName;

export function checkObjectSize(size, name) {
  checkAssetSize(size, name);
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
  const rawArch = arch.slice(4);
  const channelNames = assetNames(version, rawArch);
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
  const legacyFile = await inspect(channelNames.legacy, 'text/plain');
  const trustFile = await inspect(channelNames.trust, 'application/json');
  const catalog = await inspect(channelNames.catalog);
  inputs.push(trustFile, catalog);
  const trust = validateTrustDocument(JSON.parse(await readFile(trustFile.file, 'utf8')), {
    version,
    arch: rawArch,
    rehearsalId: rehearsalId ?? null,
  });
  const feed = JSON.parse((await readFile(feedFile.file, 'utf8')).replace(/^\uFEFF/, ''));
  const assets = validateFeed(feed, rawArch).filter((item) => item.Version === version);
  assert(
    assets.filter((item) => item.Type === 'Full').length === 1 &&
      assets.filter((item) => item.Type === 'Delta').length <= 1,
    'Expected one full package and at most one delta.',
  );
  const legacy = (await readFile(legacyFile.file, 'utf8')).trim().split(/\r?\n/);
  const keep = [];
  const names = new Set();
  for (const item of assets) {
    const name = item.FileName;
    names.add(name);
    const entry = await inspect(name, WINDOWS_BINARY_TYPE, ['sha256', 'sha1']);
    assert.equal(item.Size, entry.size);
    assert.equal(item.SHA256?.toLowerCase(), entry.sha256);
    assert(
      Array.isArray(trust.packages[name]) && trust.packages[name].includes(entry.sha256),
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
