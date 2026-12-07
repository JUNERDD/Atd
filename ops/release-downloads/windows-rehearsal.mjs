// Only the two signed rehearsal builds from the same protected workflow reach this bucket.
// No caller-provided bucket, host, arbitrary prefix or production pointer is accepted.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assetNames,
  expectedPackage,
  isEarlierVersion,
  releaseVersion,
} from '../../apps/windows/packaging/release/identity.mjs';
import { openBucket } from './bucket.mjs';
import { publicUrl, verifyDelivery, verifyText, verifyAbsent } from './delivery.mjs';
import { WINDOWS, readWindowsChannel, windowsFeed } from './windows.mjs';

const origin = 'https://rehearsal-downloads.atd.best';
const cacheControl = 'private, no-store';
const bucketName = 'atd-windows-update-rehearsal';

export function rehearsalPrefix(id) {
  assert(/^[1-9]\d{0,19}-[1-9]\d{0,5}$/.test(id), 'Invalid GitHub run/attempt.');
  return 'rehearsal/' + id + '/windows/';
}

export function baseVersion(target, tags) {
  const targetRc = releaseVersion(target).rc !== undefined;
  const earlier = tags
    .filter((tag) => /^v\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(tag))
    .map((tag) => tag.slice(1))
    .filter((v) => isEarlierVersion(v, target) && (v.includes('-rc.') || !targetRc));
  const base = earlier.sort((a, b) =>
    isEarlierVersion(a, b) ? 1 : isEarlierVersion(b, a) ? -1 : 0,
  )[0];
  assert(base, 'No earlier product tag can update to the planned rehearsal version.');
  return base;
}

export async function plan(directory, base, version, id) {
  const prefix = rehearsalPrefix(id);
  assert(isEarlierVersion(base, version), 'An earlier installed version is required.');
  const objects = [];
  const feeds = [];
  for (const arch of WINDOWS) {
    const path = prefix + arch + '/';
    const artifact = { arch, feedName: windowsFeed(arch) };
    for (const [stage, v] of [
      ['base', base],
      ['target', version],
    ]) {
      const dir = join(directory, stage, arch);
      const trust = JSON.parse(
        await readFile(join(dir, assetNames(v, arch.slice(4)).trust), 'utf8'),
      );
      const release = await readWindowsChannel({
        directory: dir,
        version: v,
        artifact,
        rehearsalId: id,
      });
      if (stage === 'target') {
        assert.equal(trust.deltaBaseVersion, base, 'Target trust lacks its signed rehearsal base.');
        assert.deepEqual(
          JSON.parse(release.feed)
            .Assets.map((a) => a.Type)
            .sort((a, b) => a.localeCompare(b)),
          ['Delta', 'Full'],
        );
        feeds.push({ key: path + windowsFeed(arch), text: release.feed, type: 'application/json' });
        feeds.push({ key: path + 'RELEASES', text: release.legacy, type: 'text/plain' });
      }
      objects.push(
        ...release.inputs.map((artifact) => ({ key: path + artifact.name, artifact, version: v })),
      );
    }
  }
  return { prefix, objects, feeds };
}

async function run() {
  const [mode, directory, base, target, id] = process.argv.slice(2);
  assert(['publish', 'clean', 'inspect'].includes(mode), 'Use publish, clean or inspect.');
  const prefix = rehearsalPrefix(id);
  assert(isEarlierVersion(base, target));
  if (mode === 'inspect') {
    const transfer = await plan(directory, base, target, id);
    console.log(
      JSON.stringify({
        bucket: bucketName,
        origin,
        keys: [...transfer.objects, ...transfer.feeds].map((o) => o.key),
      }),
    );
    return;
  }
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(id, process.env.GITHUB_RUN_ID + '-' + process.env.GITHUB_RUN_ATTEMPT);
  const scratch = await mkdtemp(join(tmpdir(), 'atd-rehearsal-storage-'));
  try {
    const bucket = openBucket({ bucket: bucketName, prefix, directory: scratch });
    if (mode === 'clean') {
      for (const arch of WINDOWS) {
        const names = [windowsFeed(arch), 'RELEASES'];
        for (const version of [base, target]) {
          const rawArch = arch.slice(4);
          const channelNames = assetNames(version, rawArch);
          names.push(
            channelNames.trust,
            channelNames.catalog,
            expectedPackage(version, rawArch, 'Full'),
            expectedPackage(version, rawArch, 'Delta'),
          );
        }
        for (const name of names) {
          const key = prefix + arch + '/' + name;
          bucket.remove(key);
          await verifyAbsent(publicUrl(origin, key));
        }
      }
      return;
    }
    const transfer = await plan(directory, base, target, id);
    for (const { key, artifact, version } of transfer.objects) {
      bucket.uploadImmutable(artifact, key, version, cacheControl);
      await verifyDelivery({
        url: publicUrl(origin, key),
        artifact,
        cacheControl,
        full: true,
      });
    }
    for (const { key, text, type } of transfer.feeds) {
      await bucket.putText(key, text, type, cacheControl);
      await verifyText({ url: publicUrl(origin, key), expected: text, cacheControl });
    }
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await run();
