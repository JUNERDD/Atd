import {
  buildPerUserSdk,
  packPerUser,
  verifyPerUserSdk,
} from '../packaging/release/per-user-sdk.mjs';
import { createHash } from 'node:crypto';
import { readArchive } from '../../macos/scripts/addons/archive.mjs';
import {
  archiveName,
  COMPUTER_BROWSER,
  MANIFEST_FILE,
} from '../../macos/scripts/addons/layout.mjs';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { build } from './build.mjs';
import { pack as sparsePack } from './development-signing.mjs';
import {
  applicationId,
  assetNames,
  bootstrap,
  packageFiles,
  packageName,
  productFiles,
  publisherId,
  readJson,
  releaseSigner,
  releaseVersion,
  sha256,
} from '../packaging/release/identity.mjs';
import { checkedAsset, download, repo, run, verifySigner } from '../packaging/release/tools.mjs';
import {
  buildCatalog,
  checkCatalog,
  comparePayload,
  expectedPackage,
  previousFull,
  validateFeed,
  verifyUpdateEntry,
  vpkFeed,
} from '../packaging/release/update-assets.mjs';
import {
  restoreServiceComponent,
  serviceComponentInputs,
} from '../packaging/release/service-component.mjs';
import { writeReceipt } from '../packaging/release/receipt.mjs';

const vendorNode = 'resources/node/node.exe';
const phaseNames = ['prepare', 'build', 'package', 'verify'];
const { values } = parseArgs({
  options: {
    phase: { type: 'string', default: 'build' },
    'work-dir': { type: 'string' },
    version: { type: 'string' },
    unsigned: { type: 'boolean' },
    'no-delta': { type: 'boolean' },
    component: { type: 'string' },
    'component-sha256': { type: 'string' },
    'previous-artifact': { type: 'string' },
  },
});
if (process.platform !== 'win32')
  throw new Error('Build Windows installers on a native Windows runner.');
if (!values['work-dir'])
  throw new Error('Pass an isolated --work-dir for this Windows packaging invocation.');
const phase = values.phase;
const unsigned = values.unsigned;
if (!phaseNames.includes(phase) || (unsigned && ['package', 'verify'].includes(phase)))
  throw new Error('Unsupported Windows packaging phase and signing mode.');
const version =
  values.version ?? (await readJson(path.join(repo, 'apps/windows/package.json'))).version;
const versionInfo = releaseVersion(version);
const arch = process.arch;
const names = assetNames(version, arch);
const work = path.resolve(values['work-dir']);
const layout = path.join(work, 'layout');
const output = path.join(work, 'release');
const scratch = path.join(work, 'scratch');
const addonsDir = path.join(work, 'addons');
const probe = path.join(work, 'Atd.SigningProbe.exe');
const bootstrapFile = path.join(layout, bootstrap);
const receiptPath = path.join(work, 'package.json');
const releaseIdentity = unsigned ? null : releaseSigner(process.env);
const rehearsal = process.env.ATD_WINDOWS_REHEARSAL_MIRROR_ID ?? null;
if (
  (rehearsal !== null && !/^[1-9][0-9]*-[1-9][0-9]*$/.test(rehearsal)) ||
  (values['previous-artifact'] && (!rehearsal || values['no-delta'])) ||
  (phase === 'package' && rehearsal && !values['previous-artifact'] && !values['no-delta'])
) {
  throw new Error(
    'An isolated rehearsal must explicitly select its local base artifact or build a full only.',
  );
}
const verifier = path.join(repo, 'apps/windows/scripts/verify-app.mjs');

async function prepare() {
  await mkdir(work, { recursive: false });
  let browserPins;
  if (values.component) {
    browserPins = await restoreServiceComponent(
      path.resolve(values.component),
      work,
      await serviceComponentInputs(version, arch),
      values['component-sha256'],
    );
  } else {
    if (values['component-sha256']) throw new Error('The component path is missing.');
    await mkdir(layout);
    const { prepareServicePack } = await import('./prepare-service-pack.mjs');
    const prepared = await prepareServicePack({ layout, addonsDir, marketingVersion: version });
    if (prepared.arch !== arch || path.resolve(prepared.node) !== path.join(layout, vendorNode))
      throw new Error('The prepared service Node differs from the native release target.');
    browserPins = prepared.browserPins;
  }
  await mkdir(output);
  await mkdir(scratch);
  await writeFile(path.join(work, 'browser.json'), JSON.stringify(browserPins));
  await run(process.execPath, [
    verifier,
    'addons',
    '--arch',
    arch,
    '--layout',
    layout,
    '--addons-dir',
    addonsDir,
  ]);
  await buildPerUserSdk(scratch, layout, arch);
  if (unsigned) return;
  await download('https://go.microsoft.com/fwlink/p/?LinkId=2124703', bootstrapFile, {
    follow: true,
    limit: 16 * 1024 * 1024,
  });
  await verifySigner(bootstrapFile, { microsoft: true });
  const source = path.join(scratch, 'probe.rs');
  await writeFile(source, 'fn main() {}\n');
  await run('rustc.exe', ['-C', 'strip=symbols', '-o', probe, source]);
}

async function signInputs() {
  const pins = await readJson(path.join(work, 'browser.json'));
  const lock = await readJson(path.join(addonsDir, names.lock));
  const artifact = lock.addons.find(
    (entry) => entry.id === COMPUTER_BROWSER && entry.arch === arch && entry.platform === 'win32',
  );
  if (!artifact) throw new Error('The prepared Windows browser worker is not in its release lock.');
  const archive = await readFile(path.join(addonsDir, archiveName(artifact)));
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  if (archive.length !== artifact.size || digest(archive) !== artifact.sha256)
    throw new Error('The browser worker archive differs from its locked bytes.');
  const [manifest] = readArchive(archive).entries;
  if (
    manifest?.path !== MANIFEST_FILE ||
    digest(manifest.data) !== pins.ATD_WINDOWS_BROWSER_MANIFEST_SHA256
  )
    throw new Error(
      'The compiler pin does not identify addon.json from the staged browser archive.',
    );
  if (
    !/^[a-f0-9]{64}$/.test(pins.ATD_WINDOWS_BROWSER_MANIFEST_SHA256) ||
    pins.ATD_WINDOWS_BROWSER_NODE_SHA256 !== (await sha256(path.join(layout, vendorNode)))
  )
    throw new Error('The Windows browser pins differ from the prepared Node or manifest.');
  Object.assign(process.env, pins, {
    ATD_WINDOWS_PACKAGE_NAME: packageName,
    ATD_WINDOWS_PACKAGE_PUBLISHER: releaseIdentity?.subject ?? 'CN=Atd Windows Local Development',
    ATD_WINDOWS_APPLICATION_ID: applicationId,
    ATD_WINDOWS_RELEASE_VERSION: version,
  });
  if (unsigned) return null;
  const leaf = await verifySigner(probe);
  Object.assign(process.env, {
    ATD_WINDOWS_PUBLISHER_SHA256: leaf,
    ATD_WINDOWS_TOAST_SIGNER_SHA256: leaf,
    ATD_WINDOWS_SIGNING_PROFILE_EKU: releaseIdentity.eku,
    ATD_WINDOWS_SIGNING_ROOT_SHA256: releaseIdentity.root,
    ATD_WINDOWS_WEBVIEW2_SETUP_SHA256: await sha256(bootstrapFile),
  });
  return leaf;
}

async function signingFiles(directory, relative = '') {
  const files = [];
  for (const item of await readdir(path.join(directory, relative), { withFileTypes: true })) {
    const name = path.posix.join(relative, item.name);
    if (item.isDirectory()) files.push(...(await signingFiles(directory, name)));
    else if (/\.(exe|dll|node|msix|ps1)$/i.test(name) && ![bootstrap, vendorNode].includes(name))
      files.push(name);
  }
  return files;
}

async function buildLayout() {
  const leaf = await signInputs();
  await build({ release: true, output: layout });
  const cargoTarget = path.resolve(repo, process.env.CARGO_TARGET_DIR ?? 'target');
  await copyFile(
    path.join(
      cargoTarget,
      process.env.CARGO_BUILD_TARGET ?? '',
      'release',
      'atd-install-integration.exe',
    ),
    path.join(layout, 'atd-install-integration.exe'),
  );
  for (const [index, file] of packageFiles.entries()) {
    await sparsePack({
      manifestOptions: {
        profile: 'release',
        publisher: releaseIdentity?.subject ?? 'CN=Atd Windows Local Development',
        version: versionInfo.msix[index],
        arch,
        explorer: index === 1,
      },
      output: path.join(layout, file),
      layout,
    });
  }
  if (unsigned) {
    await run(process.execPath, [
      verifier,
      process.env.ATD_WINDOWS_ISOLATED_TESTS === '1' ? 'app' : 'pack',
      '--arch',
      arch,
      '--layout',
      layout,
      '--addons-dir',
      addonsDir,
      '--flavor',
      'release',
      '--unsigned',
    ]);
    return;
  }
  const files = await signingFiles(layout);
  for (const required of [...productFiles, ...packageFiles])
    if (!files.includes(required)) throw new Error(`Missing release signing input: ${required}`);
  await writeFile(
    path.join(layout, 'atd-signing-files.txt'),
    files.map((file) => path.win32.normalize(file)).join('\r\n'),
  );
  // Signed but unpublished sparse packages exercise fallback and removal with the
  // actual next registered identity. Stable reserves these two higher revisions.
  for (const [index, file] of ['Next.Base.msix', 'Fallback.Base.msix'].entries()) {
    await sparsePack({
      manifestOptions: {
        profile: 'release',
        publisher: releaseIdentity.subject,
        arch,
        version: [
          ...versionInfo.parts,
          Number(versionInfo.msix[1].split('.').at(-1)) + index + 1,
        ].join('.'),
      },
      output: path.join(scratch, 'migration', file),
      layout,
    });
  }
  await writeFile(path.join(work, 'leaf.txt'), leaf);
}

function azureMetadata() {
  const Endpoint = process.env.ATD_AZURE_ENDPOINT;
  const CodeSigningAccountName = process.env.ATD_AZURE_SIGNING_ACCOUNT;
  const CertificateProfileName = process.env.ATD_AZURE_CERTIFICATE_PROFILE;
  if (
    !/^https:\/\/[a-z0-9-]+\.codesigning\.azure\.net\/?$/.test(Endpoint ?? '') ||
    ![CodeSigningAccountName, CertificateProfileName].every((item) =>
      /^[a-zA-Z0-9-]+$/.test(item ?? ''),
    )
  )
    throw new Error('Expected the approved Artifact Signing endpoint, account and profile.');
  return {
    Endpoint,
    CodeSigningAccountName,
    CertificateProfileName,
    ExcludeCredentials: [
      'EnvironmentCredential',
      'WorkloadIdentityCredential',
      'ManagedIdentityCredential',
      'SharedTokenCacheCredential',
      'VisualStudioCredential',
      'VisualStudioCodeCredential',
      'AzurePowerShellCredential',
      'AzureDeveloperCliCredential',
      'InteractiveBrowserCredential',
    ],
  };
}

async function sealPackage() {
  const leaf = (await readFile(path.join(work, 'leaf.txt'), 'utf8')).trim();
  await verifySigner(probe, { leaf });
  const files = await signingFiles(layout);
  for (const file of [...productFiles, ...packageFiles])
    await verifySigner(path.join(layout, file), { leaf });
  const { unlink } = await import('node:fs/promises');
  await unlink(path.join(layout, 'atd-signing-files.txt'));
  const sdk = path.join(layout, 'Squirrel.exe');
  await verifySigner(sdk, { leaf });
  await verifyPerUserSdk(sdk);
  const previous = values['no-delta']
    ? null
    : await previousFull({
        arch,
        version,
        scratch,
        output,
        local: values['previous-artifact'] && path.resolve(values['previous-artifact']),
      });
  const azure = path.join(scratch, 'azure.json');
  await writeFile(azure, JSON.stringify(azureMetadata()));
  const appAumid = `${packageName}_${publisherId(releaseIdentity.subject)}!${applicationId}`;
  await packPerUser(scratch, sdk, arch, [
    '--skip-updates',
    '--yes',
    'pack',
    '--packId',
    'Atd',
    '--packVersion',
    version,
    '--packDir',
    layout,
    '--mainExe',
    'atd-install-integration.exe',
    '--channel',
    names.channel,
    '--runtime',
    `win-${arch}`,
    '--outputDir',
    output,
    '--packTitle',
    'Atd',
    '--shortcuts',
    'StartMenu',
    '--aumid',
    appAumid,
    '--noPortable',
    '--azureTrustedSignFile',
    azure,
    // The per-user updater already carries the approved signature. vpk signs
    // its generated stub and the inner Setup after embedding the full package.
    '--signExclude',
    '^(?!.*[\\\\/]Atd_ExecutionStub\\.exe$).*$',
    ...(previous ? [] : ['--delta', 'None']),
  ]);
  const setup = path.join(output, names.setup);
  const { rename, rm } = await import('node:fs/promises');
  const signedSetup = path.join(scratch, 'VelopackSetup.exe');
  await rename(path.join(output, `Atd-${names.channel}-Setup.exe`), signedSetup);
  await verifySigner(signedSetup, { leaf });
  const setupBuilder = path.join(repo, 'apps/windows/packaging/release/setup-wrapper.ps1');
  await run('pwsh.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-File',
    setupBuilder,
    '-SignedSetup',
    signedSetup,
    '-Output',
    setup,
    '-SignedIntegrator',
    path.join(layout, 'atd-install-integration.exe'),
    '-Version',
    version,
    '-Leaf',
    leaf,
    '-Arch',
    arch,
    '-Scratch',
    scratch,
  ]);
  await checkedAsset(setup);
  const assets = validateFeed(await vpkFeed(output, names), arch);
  const current = assets.filter((item) => item.Version === version);
  const { installed, members, reconstructed } = await buildCatalog({
    arch,
    version,
    leaf,
    output,
    scratch,
    previous,
    assets,
  });
  await comparePayload(layout, installed, {
    allowGenerated: ['sq.version', 'Atd_ExecutionStub.exe'],
  });
  await verifyPerUserSdk(path.join(installed, 'Squirrel.exe'));
  for (const file of ['Squirrel.exe', 'Atd_ExecutionStub.exe'])
    await verifySigner(path.join(installed, file), { leaf });
  for (const file of [vendorNode, bootstrap])
    await verifySigner(path.join(installed, file), {
      microsoft: file === bootstrap,
      ...(file === vendorNode ? { vendor: true } : {}),
    });
  await writeFile(
    path.join(output, names.feed),
    JSON.stringify({ Assets: [...current, ...(previous ? [previous.prior] : [])] }),
  );
  const legacy = [...current, ...(previous ? [previous.prior] : [])]
    .map((asset) => {
      if (!/^[a-f0-9]{40}$/i.test(asset.SHA1))
        throw new Error('Missing Velopack SHA-1 legacy field.');
      return `${asset.SHA1} ${asset.FileName} ${asset.Size}`;
    })
    .join('\r\n');
  await writeFile(path.join(output, names.legacy), `${legacy}\r\n`);
  const artifacts = [
    names.setup,
    names.catalog,
    names.trust,
    names.feed,
    names.legacy,
    names.lock,
    ...current.map((item) => item.FileName),
  ];
  for (const item of await readdir(addonsDir)) {
    if (item === names.lock || /^Atd-addon-.*-win32-(?:x64|arm64)\.tar\.gz$/.test(item)) {
      await copyFile(path.join(addonsDir, item), path.join(output, item));
      if (item !== names.lock) artifacts.push(item);
    }
  }
  for (const item of await readdir(output))
    if (!artifacts.includes(item)) await rm(path.join(output, item), { force: true });
  await writeFile(
    receiptPath,
    JSON.stringify({
      leaf,
      members,
      artifacts,
      installed,
      setup,
      files,
      reconstructed,
      previous,
      deltaDisabled: values['no-delta'] === true,
      rehearsal,
    }),
  );
}

async function verifyPackage() {
  const {
    leaf,
    members,
    artifacts,
    installed,
    setup,
    files,
    reconstructed,
    previous,
    deltaDisabled,
    rehearsal: packagedRehearsal,
  } = await readJson(receiptPath);
  if (packagedRehearsal !== rehearsal)
    throw new Error('The verifier does not belong to the packaged release flavor.');
  await checkCatalog({ file: path.join(output, names.catalog), members, leaf });
  await verifyUpdateEntry({ arch, version, installed, output, scratch, reconstructed });
  // Release gates consume the image extracted from the actual nupkg, including native
  // modules, sparse packages, Chromium worker bundle and the three PE identities.
  await run(process.execPath, [
    verifier,
    'app',
    '--arch',
    arch,
    '--layout',
    installed,
    '--addons-dir',
    addonsDir,
    '--flavor',
    'release',
    '--signer',
    leaf,
    '--installer',
    setup,
  ]);
  for (const file of files) {
    if (file.endsWith('.msix')) continue;
    await checkedAsset(path.join(installed, file));
  }
  const smoke = path.join(repo, 'apps/windows/packaging/release/installation-smoke.ps1');
  const installationEvidence = path.join(scratch, 'installation.json');
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-File',
    smoke,
    '-Setup',
    setup,
    '-FullPackage',
    path.join(output, expectedPackage(version, arch, 'Full')),
    '-Version',
    version,
    '-Leaf',
    leaf,
    '-PublisherId',
    publisherId(releaseIdentity.subject),
    '-EvidenceReport',
    installationEvidence,
    '-CandidateLayout',
    installed,
    '-PreviousLookup',
    previous ? 'verified' : deltaDisabled ? 'disabled' : 'none-available',
    '-NextBase',
    path.join(scratch, 'migration', 'Next.Base.msix'),
    '-FallbackBase',
    path.join(scratch, 'migration', 'Fallback.Base.msix'),
  ];
  if (previous) {
    const base = assetNames(previous.prior.Version, arch);
    const previousSetup = previous.localSetup ?? path.join(scratch, base.setup);
    if (!previous.localSetup) {
      if (rehearsal) throw new Error('The isolated rehearsal cannot fetch a production Setup.');
      await download(
        `https://downloads.atd.best/releases/v${previous.prior.Version}/${base.setup}`,
        previousSetup,
      );
    }
    await verifySigner(previousSetup, { leaf: previous.leaf });
    args.push(
      '-PreviousSetup',
      previousSetup,
      '-PreviousVersion',
      previous.prior.Version,
      '-PreviousLeaf',
      previous.leaf,
      '-PreviousCandidateLayout',
      path.join(scratch, 'base'),
      '-UpgradePackage',
      reconstructed ?? path.join(output, expectedPackage(version, arch, 'Full')),
      '-UpgradeEvidenceDirectory',
      output,
    );
  }
  await run('pwsh.exe', args);
  await run('pwsh.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-File',
    path.join(repo, 'apps/windows/packaging/release/uninstall-reinstall.ps1'),
    '-Setup',
    setup,
    '-Version',
    version,
    '-Leaf',
    leaf,
  ]);
  await writeReceipt(output, {
    arch,
    version,
    artifacts,
    installation: await readJson(installationEvidence),
    rehearsal,
  });
}

switch (phase) {
  case 'prepare':
    await prepare();
    break;
  case 'build':
    await buildLayout();
    break;
  case 'package':
    await sealPackage();
    break;
  case 'verify':
    await verifyPackage();
    break;
}
