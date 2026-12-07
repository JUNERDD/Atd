import { copyFile, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { nodePath } from '../../scripts/verify-app/paths.mjs';
import { signingFiles } from './build-layout.mjs';
import {
  applicationId,
  bootstrap,
  packageFiles,
  packageName,
  productFiles,
  publisherId,
  validateFeed,
} from './identity.mjs';
import { packPerUser, verifyPerUserSdk } from './per-user-sdk.mjs';
import { checkedAsset, repo, run, verifySigner } from './tools.mjs';
import { buildCatalog, comparePayload, previousFull, vpkFeed } from './update-assets.mjs';

export function azureMetadata(environment = process.env) {
  const Endpoint = environment.ATD_AZURE_ENDPOINT;
  const CodeSigningAccountName = environment.ATD_AZURE_SIGNING_ACCOUNT;
  const CertificateProfileName = environment.ATD_AZURE_CERTIFICATE_PROFILE;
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

export async function sealPackage({
  work,
  layout,
  output,
  scratch,
  addonsDir,
  probe,
  receiptPath,
  version,
  arch,
  names,
  releaseIdentity,
  rehearsal,
  noDelta,
  previousArtifact,
}) {
  const leaf = (await readFile(path.join(work, 'leaf.txt'), 'utf8')).trim();
  await verifySigner(probe, { leaf });
  const files = await signingFiles(layout);
  for (const file of [...productFiles, ...packageFiles])
    await verifySigner(path.join(layout, file), { leaf });
  await unlink(path.join(layout, 'atd-signing-files.txt'));
  const sdk = path.join(layout, 'Squirrel.exe');
  await verifySigner(sdk, { leaf });
  await verifyPerUserSdk(sdk);
  const previous = noDelta
    ? null
    : await previousFull({
        arch,
        version,
        scratch,
        output,
        local: previousArtifact && path.resolve(previousArtifact),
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
  for (const file of [nodePath, bootstrap])
    await verifySigner(path.join(installed, file), {
      microsoft: file === bootstrap,
      ...(file === nodePath ? { vendor: true } : {}),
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
      deltaDisabled: noDelta === true,
      rehearsal,
    }),
  );
}
