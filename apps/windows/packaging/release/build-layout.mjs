import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readArchive } from '../../../../scripts/packaging/addons/archive.mjs';
import {
  archiveName,
  COMPUTER_BROWSER,
  MANIFEST_FILE,
} from '../../../../scripts/packaging/addons/layout.mjs';
import { build } from '../../scripts/build.mjs';
import { pack as sparsePack } from '../../scripts/development-signing.mjs';
import { nodePath } from '../../scripts/verify-app/paths.mjs';
import {
  applicationId,
  bootstrap,
  packageFiles,
  packageName,
  productFiles,
  readJson,
  sha256,
} from './identity.mjs';
import { buildPerUserSdk } from './per-user-sdk.mjs';
import { restoreServiceComponent, serviceComponentInputs } from './service-component.mjs';
import { download, repo, run, verifySigner } from './tools.mjs';

export async function prepare({
  work,
  layout,
  output,
  scratch,
  addonsDir,
  probe,
  bootstrapFile,
  version,
  arch,
  unsigned,
  verifier,
  component,
  componentSha256,
}) {
  await mkdir(work, { recursive: false });
  let browserPins;
  if (component) {
    browserPins = await restoreServiceComponent(
      path.resolve(component),
      work,
      await serviceComponentInputs(version, arch),
      componentSha256,
    );
  } else {
    if (componentSha256) throw new Error('The component path is missing.');
    await mkdir(layout);
    const { prepareServicePack } = await import('../../scripts/prepare-service-pack.mjs');
    const prepared = await prepareServicePack({ layout, addonsDir, marketingVersion: version });
    if (prepared.arch !== arch || path.resolve(prepared.node) !== path.join(layout, nodePath))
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

async function signInputs({
  work,
  layout,
  addonsDir,
  probe,
  bootstrapFile,
  version,
  arch,
  names,
  unsigned,
  releaseIdentity,
}) {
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
    pins.ATD_WINDOWS_BROWSER_NODE_SHA256 !== (await sha256(path.join(layout, nodePath)))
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

export async function signingFiles(directory, relative = '') {
  const files = [];
  for (const item of await readdir(path.join(directory, relative), { withFileTypes: true })) {
    const name = path.posix.join(relative, item.name);
    if (item.isDirectory()) files.push(...(await signingFiles(directory, name)));
    else if (/\.(exe|dll|node|msix|ps1)$/i.test(name) && ![bootstrap, nodePath].includes(name))
      files.push(name);
  }
  return files;
}

export async function buildLayout(context) {
  const {
    work,
    layout,
    scratch,
    addonsDir,
    versionInfo,
    arch,
    unsigned,
    releaseIdentity,
    verifier,
  } = context;
  const leaf = await signInputs(context);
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
