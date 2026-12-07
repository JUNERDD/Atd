import path from 'node:path';
import { assetNames, expectedPackage, publisherId, readJson } from './identity.mjs';
import { writeReceipt } from './receipt.mjs';
import { checkedAsset, download, repo, run, verifySigner } from './tools.mjs';
import { checkCatalog, verifyUpdateEntry } from './update-assets.mjs';

export async function verifyPackage({
  output,
  scratch,
  addonsDir,
  receiptPath,
  version,
  arch,
  names,
  releaseIdentity,
  rehearsal,
  verifier,
}) {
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
  const smoke = path.join(repo, 'apps/windows/test/release/installation-smoke.ps1');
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
    path.join(repo, 'apps/windows/test/release/uninstall-reinstall.ps1'),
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
