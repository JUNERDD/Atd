import { archiveName, releaseUrls } from '../../../macos/scripts/addons/layout.mjs';
import { checkBuildLock } from '../../../macos/scripts/addons/schema.mjs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assetNames, isEarlierVersion, readJson, sha256, windowsArches } from './identity.mjs';
import { checkedAsset } from './tools.mjs';
import { expectedPackage, validateFeed, validateTrustChannel } from './update-assets.mjs';

const byName = (left, right) => left.localeCompare(right, 'en');

function validateInstallation(installation, arch, version) {
  const states = [
    'first-install-no-previous-release',
    'first-install-delta-disabled',
    'authenticated-only-no-interactive-desktop',
    'prepared-applied',
  ];
  const versionedIdentity = new RegExp(
    `^com\\.junerdd\\.ai_(?:[0-9]+\\.){3}[0-9]+_${arch}_[a-z0-9.-]*_[0-9abcdefghjkmnpqrstvwxyz]{13}$`,
  );
  if (
    !installation ||
    installation.schemaVersion !== 1 ||
    installation.arch !== arch ||
    installation.version !== version ||
    installation.uninstallVerified !== true ||
    installation.immediateReinstallVerified !== true ||
    !states.includes(installation.upgrade) ||
    !versionedIdentity.test(installation.packageFullName ?? '')
  ) {
    throw new Error(`Invalid Windows ${arch} installed smoke evidence.`);
  }
  const firstInstall = installation.upgrade.startsWith('first-install-');
  const lookup = firstInstall
    ? installation.upgrade === 'first-install-delta-disabled'
      ? 'disabled'
      : 'none-available'
    : 'verified';
  if (installation.previousLookup !== lookup)
    throw new Error(
      `The Windows ${arch} installed smoke previous lookup disagrees with its outcome.`,
    );
  if (
    firstInstall
      ? installation.previousVersion !== null || installation.previousPackageFullName !== null
      : !isEarlierVersion(installation.previousVersion, version) ||
        !versionedIdentity.test(installation.previousPackageFullName ?? '') ||
        installation.packageFullName === installation.previousPackageFullName
  ) {
    throw new Error(
      `Windows ${arch} installed smoke evidence lacks a distinct authenticated predecessor.`,
    );
  }
}

export async function writeReceipt(
  directory,
  { arch, version, artifacts, installation, rehearsal = null },
) {
  validateInstallation(installation, arch, version);
  const files = [];
  for (const name of artifacts.sort(byName)) {
    const file = path.join(directory, name);
    files.push({ name, size: await checkedAsset(file), sha256: await sha256(file) });
  }
  await writeFile(
    path.join(directory, assetNames(version, arch).receipt),
    `${JSON.stringify({ schemaVersion: 1, version, arch, files, installation, rehearsal }, null, 2)}\n`,
  );
}

async function verifiedArchitecture(directory, version, arch) {
  const names = assetNames(version, arch);
  const receipt = await readJson(path.join(directory, names.receipt));
  if (
    receipt.schemaVersion !== 1 ||
    receipt.version !== version ||
    receipt.arch !== arch ||
    !Array.isArray(receipt.files)
  )
    throw new Error(`Invalid Windows ${arch} candidate receipt.`);
  if (receipt.rehearsal !== null)
    throw new Error('An isolated Windows rehearsal artifact cannot be promoted.');
  validateInstallation(receipt.installation, arch, version);
  const lock = await readJson(path.join(directory, names.lock));
  const feed = validateFeed(await readJson(path.join(directory, names.feed)), arch);
  const trust = await readJson(path.join(directory, names.trust));
  validateTrustChannel(trust);
  const current = feed.filter((asset) => asset.Version === version);
  if (
    !current.some(
      (asset) => asset.Type === 'Full' && asset.FileName === expectedPackage(version, arch, 'Full'),
    ) ||
    trust.version !== version ||
    trust.arch !== arch ||
    trust.flavor !== 'release' ||
    trust.packageId !== 'Atd' ||
    !/^[a-f0-9]{64}$/.test(trust.leafSha256) ||
    JSON.stringify(Object.keys(trust.packages).sort(byName)) !==
      JSON.stringify(current.map((asset) => asset.FileName).sort(byName))
  )
    throw new Error(`The Windows ${arch} feed disagrees with the collected release version.`);
  checkBuildLock(lock, arch, names.lock, 'win32');

  const expected = new Map();
  const releaseFiles = [
    names.setup,
    names.catalog,
    names.trust,
    names.feed,
    names.legacy,
    names.lock,
  ];
  for (const name of releaseFiles) expected.set(name, {});
  for (const asset of current) {
    const digests = trust.packages[asset.FileName];
    if (!Array.isArray(digests) || digests[0] !== asset.SHA256.toLowerCase()) {
      throw new Error(`The Windows trust manifest disagrees with ${asset.FileName}.`);
    }
    expected.set(asset.FileName, { size: asset.Size, sha256: digests[0] });
  }
  for (const addon of lock.addons) {
    if (
      addon.platform !== 'win32' ||
      addon.arch !== arch ||
      !/^[a-z0-9-]+$/.test(addon.id) ||
      !/^[0-9a-z.-]+$/.test(addon.version)
    ) {
      throw new Error(`Invalid add-on pin in ${names.lock}.`);
    }
    const fileName = archiveName(addon);
    const urls = releaseUrls(addon, version);
    if (addon.urls.length !== urls.length || addon.urls.some((url, index) => url !== urls[index]))
      throw new Error(`Unexpected Windows add-on release URL in ${names.lock}.`);
    expected.set(fileName, { size: addon.size, sha256: addon.sha256 });
  }

  const paths = [];
  for (const entry of receipt.files) {
    const want = expected.get(entry.name);
    if (!want) throw new Error(`Unexpected or duplicate Windows release asset ${entry.name}.`);
    const file = path.join(directory, entry.name);
    const actualSize = await checkedAsset(file);
    const actualHash = await sha256(file);
    if (
      actualSize !== entry.size ||
      actualHash !== entry.sha256 ||
      (want.size !== undefined && (actualSize !== want.size || actualHash !== want.sha256))
    )
      throw new Error(`Windows release asset differs from its receipt: ${entry.name}`);
    paths.push(entry.name);
    expected.delete(entry.name);
  }
  if (expected.size)
    throw new Error(`Missing Windows artifacts: ${[...expected.keys()].join(', ')}`);
  return paths;
}

export async function verifyReceipt(directory, version) {
  const paths = await Promise.all(
    windowsArches.map((arch) => verifiedArchitecture(directory, version, arch)),
  );
  return paths.flat().sort(byName);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory, version] = process.argv.slice(2);
  const files = await verifyReceipt(directory, version);
  // A single canonical list is used for both draft upload and verification.
  process.stdout.write(`${files.join('\n')}\n`);
}
