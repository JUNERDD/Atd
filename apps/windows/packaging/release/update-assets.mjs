import { cp, mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetNames, isEarlierVersion, readJson, releaseVersion, sha256 } from './identity.mjs';
import { checkedAsset, download, run, verifyMember, verifySigner } from './tools.mjs';

const extractScript = fileURLToPath(new URL('./extract-package.ps1', import.meta.url));
const feedOrigin = 'https://downloads.atd.best';

export function validateTrustChannel(trust, rehearsalId = null) {
  const accepted =
    rehearsalId === null
      ? !Object.hasOwn(trust, 'rehearsalId')
      : /^[1-9][0-9]*-[1-9][0-9]*$/.test(rehearsalId) && trust.rehearsalId === rehearsalId;
  if (!accepted)
    throw new Error('The signed Windows trust document belongs to a different release channel.');
}

export function expectedPackage(version, arch, type) {
  releaseVersion(version);
  if (!['Full', 'Delta'].includes(type)) throw new Error('Unknown Velopack package type.');
  return `Atd-${version}-${assetNames(version, arch).channel}-${type.toLowerCase()}.nupkg`;
}

export function validateFeed(feed, arch) {
  if (!Array.isArray(feed.Assets) || feed.Assets.length < 1 || feed.Assets.length > 10)
    throw new Error('Invalid Velopack release feed.');
  const names = new Set();
  for (const asset of feed.Assets) {
    if (
      asset.PackageId !== 'Atd' ||
      asset.FileName !== expectedPackage(asset.Version, arch, asset.Type) ||
      names.has(asset.FileName) ||
      !/^[0-9a-f]{64}$/i.test(asset.SHA256) ||
      !Number.isSafeInteger(asset.Size)
    )
      throw new Error(`Invalid Velopack feed entry: ${asset.FileName}`);
    names.add(asset.FileName);
  }
  return feed.Assets;
}

export function extractPayload(file, destination, { perUser = false } = {}) {
  return run('pwsh.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-File',
    extractScript,
    '-File',
    file,
    '-Destination',
    destination,
    ...(perUser ? ['-PerUser'] : []),
  ]);
}

export async function previousFull({
  arch,
  version,
  scratch,
  output,
  upstream = feedOrigin,
  local,
}) {
  const names = assetNames(version, arch);
  const versionInfo = releaseVersion(version);
  // Stable releases never derive from previews. Preview catalog generation can use a prior
  // preview from the same feed. Preview installs can still fall back to the next stable full.
  const prefix = `${upstream}${versionInfo.rc === undefined ? '' : '/rc'}/windows/${names.channel}`;
  async function obtain(name, file, options = {}) {
    if (!local) return download(`${prefix}/${name}`, file, options);
    const source = path.join(local, name);
    if ((await checkedAsset(source)) >= (options.limit ?? Infinity))
      throw new Error(`The isolated rehearsal previous asset has excessive size: ${name}.`);
    await cp(source, file);
    return true;
  }
  const feedFile = path.join(scratch, names.feed);
  if (!(await obtain(names.feed, feedFile, { optional: true, limit: 128 * 1024 }))) return null;
  const assets = validateFeed(await readJson(feedFile), arch);
  const prior = assets
    .filter((asset) => asset.Type === 'Full' && isEarlierVersion(asset.Version, version))
    .sort((a, b) => (isEarlierVersion(a.Version, b.Version) ? 1 : -1))[0];
  if (!prior) {
    if (local) throw new Error('The rehearsal base artifact has no earlier full package.');
    return null;
  }

  const trusted = assetNames(prior.Version, arch);
  const file = path.join(output, prior.FileName);
  const sidecar = path.join(scratch, trusted.trust);
  const catalogue = path.join(scratch, trusted.catalog);
  await obtain(trusted.trust, sidecar, { limit: 128 * 1024 });
  await obtain(trusted.catalog, catalogue, { limit: 1024 * 1024 });
  const leaf = await verifySigner(catalogue);
  await verifyMember(catalogue, sidecar);
  const trust = await readJson(sidecar);
  const rehearsalId = local ? process.env.ATD_WINDOWS_REHEARSAL_MIRROR_ID : null;
  if (local && !rehearsalId)
    throw new Error('A local previous package requires the approved rehearsal ID.');
  validateTrustChannel(trust, rehearsalId);
  if (
    trust.version !== prior.Version ||
    trust.arch !== arch ||
    trust.flavor !== 'release' ||
    trust.packageId !== 'Atd' ||
    trust.leafSha256 !== leaf ||
    !trust.packages?.[prior.FileName]?.includes(prior.SHA256.toLowerCase())
  )
    throw new Error('The previous release feed disagrees with its signed trust file.');
  await obtain(prior.FileName, file);
  if (
    (await sha256(file)) !== prior.SHA256.toLowerCase() ||
    (await checkedAsset(file)) !== prior.Size
  )
    throw new Error('The previous full package differs from its signed release hash.');
  await verifyMember(catalogue, file);
  let localSetup;
  if (local) {
    const evidence = await readJson(path.join(local, trusted.receipt));
    if (
      evidence.rehearsal !== rehearsalId ||
      evidence.version !== prior.Version ||
      evidence.arch !== arch
    ) {
      throw new Error('The previous artifact was not built for this isolated rehearsal.');
    }
    const entry = evidence.files.find(({ name }) => name === trusted.setup);
    localSetup = path.join(scratch, trusted.setup);
    await obtain(trusted.setup, localSetup);
    if (
      !entry ||
      entry.sha256 !== (await sha256(localSetup)) ||
      entry.size !== (await checkedAsset(localSetup))
    )
      throw new Error('The previous rehearsal installer differs from its assembly receipt.');
    await verifySigner(localSetup, { leaf });
  }
  return { file, leaf, prior, localSetup };
}

export async function buildCatalog({ arch, version, leaf, output, scratch, previous, assets }) {
  const names = assetNames(version, arch);
  const full = assets.find((item) => item.Type === 'Full' && item.Version === version);
  const delta = assets.find((item) => item.Type === 'Delta' && item.Version === version);
  if (!full || Boolean(delta) !== Boolean(previous))
    throw new Error('Velopack did not produce the expected full/delta packages.');
  const packages = {};
  const members = [];
  const directory = path.join(scratch, 'catalog');
  await mkdir(directory, { recursive: true });

  for (const asset of [full, ...(delta ? [delta] : [])]) {
    const artifact = path.join(output, asset.FileName);
    const hash = await sha256(artifact);
    if (hash !== asset.SHA256.toLowerCase() || (await checkedAsset(artifact)) !== asset.Size)
      throw new Error(`Velopack checksum differs for ${asset.FileName}.`);
    packages[asset.FileName] = [hash];
    await cp(artifact, path.join(directory, asset.FileName));
    members.push(asset.FileName);
  }

  const installed = path.join(scratch, 'full');
  await extractPayload(path.join(output, full.FileName), installed, { perUser: true });

  let reconstructed = null;
  if (delta) {
    const base = path.join(scratch, 'base');
    await extractPayload(previous.file, base);
    const update = path.join(base, 'Squirrel.exe');
    await verifySigner(update, { leaf: previous.leaf });
    const raw = path.join(scratch, 'raw-reconstructed.nupkg');
    await run(update, [
      'patch',
      '--old',
      previous.file,
      '--delta',
      path.join(output, delta.FileName),
      '--output',
      raw,
    ]);
    await checkedAsset(raw);
    const shell = path.join(installed, 'Atd.exe');
    await verifySigner(shell, { leaf });
    reconstructed = path.join(directory, 'reconstructed.nupkg');
    const canonicalFull = path.join(scratch, 'canonical-full.nupkg');
    await run(shell, [
      '--canonicalize-update-package',
      path.join(output, full.FileName),
      canonicalFull,
    ]);
    await run(shell, ['--canonicalize-update-package', raw, reconstructed]);
    const hash = await sha256(reconstructed);
    if (hash !== (await sha256(canonicalFull)))
      throw new Error(
        'Velopack did not reconstruct the complete contents of the signed full package.',
      );
    await checkedAsset(reconstructed);
    const rebuilt = path.join(scratch, 'rebuilt');
    await extractPayload(reconstructed, rebuilt, { perUser: true });
    await comparePayload(installed, rebuilt);
    if (!packages[full.FileName].includes(hash)) {
      packages[full.FileName].push(hash);
      members.push(path.basename(reconstructed));
    }
  }
  // Normal Velopack startup can remove old full packages. Keep the actual
  // signed updater identifiable in its version's catalog for offline repair.
  await cp(path.join(installed, 'Squirrel.exe'), path.join(directory, 'Squirrel.exe'));
  members.push('Squirrel.exe');
  const rehearsalId = process.env.ATD_WINDOWS_REHEARSAL_MIRROR_ID ?? null;
  const trust = {
    ...(rehearsalId === null ? {} : { rehearsalId }),
    version,
    arch,
    flavor: 'release',
    packageId: 'Atd',
    leafSha256: leaf,
    packages,
    ...(previous ? { deltaBaseVersion: previous.prior.Version } : {}),
  };
  validateTrustChannel(trust, rehearsalId);
  const trustText = `${JSON.stringify(trust, null, 2)}\n`;
  await writeFile(path.join(directory, names.trust), trustText);
  await writeFile(path.join(output, names.trust), trustText);
  members.push(names.trust);
  const cdf = [
    '[CatalogHeader]',
    `Name=${names.catalog}`,
    'ResultDir=.',
    'PublicVersion=0x0000001',
    'EncodingType=0x00010001',
    'CatalogVersion=2',
    'HashAlgorithms=SHA256',
    '',
    '[CatalogFiles]',
    ...members.map((name) => `<HASH>${name}=${name}`),
    '',
  ];
  await writeFile(path.join(directory, 'release.cdf'), cdf.join('\r\n'));
  await run('makecat.exe', ['-v', 'release.cdf'], { cwd: directory });
  await cp(path.join(directory, names.catalog), path.join(output, names.catalog));
  return {
    installed,
    members: members.map((name) => path.join(directory, name)),
    reconstructed,
  };
}

async function payloadHashes(directory, relative = '', entries = {}) {
  for (const item of await readdir(path.join(directory, relative), { withFileTypes: true })) {
    const name = path.posix.join(relative, item.name);
    if (item.isDirectory()) await payloadHashes(directory, name, entries);
    else if (item.isFile()) entries[name] = await sha256(path.join(directory, name));
    else throw new Error(`Unexpected package member ${name}`);
  }
  return entries;
}

export async function comparePayload(canonical, candidate, { allowGenerated = [] } = {}) {
  const a = await payloadHashes(canonical);
  const b = await payloadHashes(candidate);
  for (const item of allowGenerated) delete b[item];
  if (
    Object.keys(a).length !== Object.keys(b).length ||
    Object.keys(a).some((name) => a[name] !== b[name])
  )
    throw new Error('The Velopack payload differs from the verified application tree.');
}

export async function checkCatalog({ file, members, leaf }) {
  await verifySigner(file, { leaf });
  for (const member of members) await verifyMember(file, member);
}

export async function vpkFeed(output, names) {
  return JSON.parse((await readFile(path.join(output, names.feed), 'utf8')).replace(/^\uFEFF/, ''));
}

export async function verifyUpdateEntry({
  arch,
  version,
  installed,
  output,
  scratch,
  reconstructed,
}) {
  const names = assetNames(version, arch);
  const full = expectedPackage(version, arch, 'Full');
  const feed = validateFeed(await vpkFeed(output, names), arch);
  const shell = path.join(installed, 'Atd.exe');
  for (const asset of feed.filter((item) => item.Version === version)) {
    const dir = path.join(scratch, asset.Type);
    await mkdir(dir);
    const spec = path.join(dir, 'asset.json');
    await writeFile(spec, JSON.stringify(asset));
    await run(shell, ['--verify-update-package', spec, path.join(output, asset.FileName)], {
      timeout: 120_000,
    });
  }

  const directory = path.join(scratch, 'verification');
  await mkdir(directory);
  const file = path.join(directory, full);
  const spec = path.join(scratch, 'Full', 'asset.json');
  await cp(path.join(output, names.catalog), path.join(directory, names.catalog));
  await cp(path.join(output, names.trust), path.join(directory, names.trust));
  await cp(reconstructed ?? path.join(output, full), file);
  if (reconstructed) {
    await run(shell, ['--verify-update-package', spec, file, '--reconstructed'], {
      timeout: 120_000,
    });
  }
  const bytes = await open(file, 'r+');
  try {
    const header = Buffer.alloc(1);
    await bytes.read(header, 0, 1, 0);
    header[0] ^= 1;
    await bytes.write(header, 0, 1, 0);
  } finally {
    await bytes.close();
  }
  await run(
    shell,
    ['--verify-update-package', spec, file, ...(reconstructed ? ['--reconstructed'] : [])],
    { timeout: 120_000, exit: 1 },
  );
  console.log(
    `Verified both release evidence paths and rejected tampering (${reconstructed ? '4' : '2'} actual shell invocations).`,
  );
}
