import { ADDON_IDS, archiveName, releaseUrls } from '../../../scripts/packaging/addons/layout.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assetNames,
  isEarlierVersion,
  publisherId,
  releaseSigner,
  releaseVersion,
  windowsArches,
} from '../packaging/release/identity.mjs';
import { verifyReceipt, writeReceipt } from '../packaging/release/receipt.mjs';
import {
  expectedPackage,
  validateFeed,
  validateTrustChannel,
} from '../packaging/release/update-assets.mjs';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const version = '0.13.0-rc.2';
const sha = 'a'.repeat(64);

test('MSIX variants remain monotonic across RC, stable and the next product patch', () => {
  assert.deepEqual(releaseVersion('0.13.0-rc.1').msix, ['0.13.0.0', '0.13.0.1', '0.13.0.2']);
  assert.deepEqual(releaseVersion(version).msix, ['0.13.0.3', '0.13.0.4', '0.13.0.5']);
  assert.deepEqual(releaseVersion('0.13.0').msix, ['0.13.0.65532', '0.13.0.65533', '0.13.0.65534']);
  assert.equal(isEarlierVersion(version, '0.13.0'), true);
  assert.equal(isEarlierVersion('0.13.0', '0.13.1-rc.1'), true);
  assert.equal(isEarlierVersion('0.13.0', '0.13.0'), false);
  assert.throws(() => releaseVersion('0.13.0-rc.21844'));
  assert.throws(() => releaseVersion('0.65536.0'));
  assert.throws(() => releaseVersion('0.13.0+test'));
});

test('Windows publisher ID matches the Microsoft example and profile inputs fail closed', () => {
  const subject =
    'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
  assert.equal(publisherId(subject), '8wekyb3d8bbwe');
  const inputs = {
    ATD_AZURE_PUBLISHER_SUBJECT: 'CN=Atd Fixture',
    ATD_AZURE_PROFILE_EKU: '1.3.6.1.4.1.311.97.3.47593.1',
    ATD_AZURE_ROOT_SHA256: sha,
  };
  assert.deepEqual(releaseSigner(inputs), {
    subject: 'CN=Atd Fixture',
    eku: '1.3.6.1.4.1.311.97.3.47593.1',
    root: sha,
  });
  for (const oid of [
    '1.2.3.4',
    '1.3.6.1.5.5.7.3.3',
    '1.3.6.1.4.1.311.97.1',
    '1.3.6.1.4.1.311.97.1.0',
    '1.3.6.1.4.1.311.97.1.999',
    '1.3.6.1.4.1.311.97.2',
    '1.3.6.1.4.1.311.97.2.0123',
    '1.3.6.1.4.1.311.97.03.4',
    '1.3.6.1.4.1.311.97.4..3',
    '1.3.6.1.4.1.311.97.4.3\n',
  ])
    assert.throws(
      () => releaseSigner({ ...inputs, ATD_AZURE_PROFILE_EKU: oid }),
      /unique Azure Public Trust/,
    );
  assert.throws(() => releaseSigner({ ...inputs, ATD_AZURE_ROOT_SHA256: '' }));
  assert.throws(() => releaseSigner({ ...inputs, ATD_AZURE_PUBLISHER_SUBJECT: 'CN=Atd\nOther' }));
});

test('Velopack feeds reject duplicate, cross-architecture and path-bearing assets', () => {
  const valid = {
    PackageId: 'Atd',
    Version: version,
    Type: 'Full',
    FileName: expectedPackage(version, 'arm64', 'Full'),
    Size: 10,
    SHA256: sha,
  };
  assert.deepEqual(validateFeed({ Assets: [valid] }, 'arm64'), [valid]);
  assert.throws(() => validateFeed({ Assets: [valid] }, 'x64'));
  assert.throws(() => validateFeed({ Assets: [valid, valid] }, 'arm64'));
  assert.throws(() => validateFeed({ Assets: [{ ...valid, FileName: '../evil.nupkg' }] }, 'arm64'));
});

async function createArchitecture(dir, arch, addons = ADDON_IDS) {
  const names = assetNames(version, arch);
  const full = expectedPackage(version, arch, 'Full');
  const body = `full fixture for ${arch}`;
  const addonBody = `fixture add-on for ${arch}`;
  const pins = addons.map((id) => {
    const pin = {
      id,
      version: '3.4.5',
      platform: 'win32',
      arch,
      size: addonBody.length,
      unpackedSize: addonBody.length,
      sha256: sha256(addonBody),
    };
    pin.urls = releaseUrls(pin, version);
    return pin;
  });
  const fixture = {
    [names.setup]: 'installer receipt fixture',
    [names.catalog]: 'Windows catalog receipt fixture',
    [names.legacy]: 'legacy index fixture',
    [full]: body,
    ...Object.fromEntries(pins.map((pin) => [archiveName(pin), addonBody])),
    [names.trust]: JSON.stringify({
      version,
      arch,
      packageId: 'Atd',
      flavor: 'release',
      leafSha256: sha,
      packages: { [full]: [sha256(body)] },
    }),
    [names.feed]: JSON.stringify({
      Assets: [
        {
          PackageId: 'Atd',
          Version: version,
          Type: 'Full',
          FileName: full,
          Size: body.length,
          SHA256: sha256(body),
        },
      ],
    }),
    [names.lock]: JSON.stringify({ schemaVersion: 1, addons: pins }),
  };
  for (const [name, bytes] of Object.entries(fixture)) await writeFile(path.join(dir, name), bytes);
  await writeReceipt(dir, {
    arch,
    version,
    artifacts: Object.keys(fixture),
    installation: {
      schemaVersion: 1,
      arch,
      version,
      uninstallVerified: true,
      immediateReinstallVerified: true,
      packageFullName: `com.junerdd.ai_0.13.0.4_${arch}__8wekyb3d8bbwe`,
      upgrade: 'first-install-no-previous-release',
      previousLookup: 'none-available',
      previousVersion: null,
      previousPackageFullName: null,
    },
  });
  return { names, full };
}

test('both architecture receipts independently bind every release byte before draft promotion', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-window-receipt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [x64, arm64] = await Promise.all(
    windowsArches.map((arch) => createArchitecture(dir, arch)),
  );
  const files = await verifyReceipt(dir, version);
  assert.equal(files.length, 18);
  assert(files.includes(x64.full));
  assert(files.includes(arm64.full));
  assert(!files.includes(arm64.names.receipt));
  await writeFile(path.join(dir, arm64.full), 'tampered release fixture');
  await assert.rejects(verifyReceipt(dir, version), /differs from its receipt/);
  await rm(path.join(dir, x64.names.receipt));
  await assert.rejects(verifyReceipt(dir, version), /ENOENT/);
});

test('an omitted add-on still fails when its archive, lock entry and receipt entry are all absent', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-window-receipt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await Promise.all(
    windowsArches.map((arch) => createArchitecture(dir, arch, ['computer-browser'])),
  );
  await assert.rejects(
    verifyReceipt(dir, version),
    /must pin exactly computer-browser, wps-selection/,
  );
});

test('installed smoke requires a distinct known previous package to claim a prepared update', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-window-receipt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [materialized] = await Promise.all(
    windowsArches.map((arch) => createArchitecture(dir, arch)),
  );
  const file = path.join(dir, materialized.names.receipt);
  const receipt = JSON.parse(await readFile(file, 'utf8'));
  receipt.installation.upgrade = 'prepared-applied';
  receipt.installation.previousLookup = 'verified';
  receipt.installation.previousVersion = '0.13.0-rc.1';
  receipt.installation.previousPackageFullName = receipt.installation.packageFullName;
  await writeFile(file, JSON.stringify(receipt));
  await assert.rejects(verifyReceipt(dir, version), /lacks a distinct authenticated predecessor/);
});

test('formal promotion rejects receipts made for the isolated rehearsal', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-window-receipt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [materialized] = await Promise.all(
    windowsArches.map((arch) => createArchitecture(dir, arch)),
  );
  const file = path.join(dir, materialized.names.receipt);
  const receipt = JSON.parse(await readFile(file, 'utf8'));
  receipt.rehearsal = '100-2';
  await writeFile(file, JSON.stringify(receipt));
  await assert.rejects(verifyReceipt(dir, version), /rehearsal artifact cannot be promoted/);
});

test('the signed trust channel requires the exact rehearsal ID or complete field absence for release', () => {
  assert.doesNotThrow(() => validateTrustChannel({}));
  assert.doesNotThrow(() => validateTrustChannel({ rehearsalId: '300-2' }, '300-2'));
  assert.throws(() => validateTrustChannel({ rehearsalId: '300-2' }), /different release channel/);
  assert.throws(() => validateTrustChannel({ rehearsalId: null }), /different release channel/);
  assert.throws(() => validateTrustChannel({}, '300-2'), /different release channel/);
  assert.throws(
    () => validateTrustChannel({ rehearsalId: '300-2' }, '300-1'),
    /different release channel/,
  );
  assert.throws(() => validateTrustChannel({ rehearsalId: '' }, ''), /different release channel/);
});

test('formal promotion independently rejects an isolated signature channel in raw trust metadata', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-window-receipt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [materialized] = await Promise.all(
    windowsArches.map((arch) => createArchitecture(dir, arch)),
  );
  const file = path.join(dir, materialized.names.trust);
  const trust = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...trust, rehearsalId: '300-2' }));
  await assert.rejects(
    verifyReceipt(dir, version),
    /signed Windows trust document belongs to a different release channel/,
  );
});
