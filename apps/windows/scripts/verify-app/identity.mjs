import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { developmentPublisher, manifest } from '../../packaging/sparse-msix/manifest.mjs';
import { native, platformTool, powershell, sdkTool } from './native.mjs';

const executables = {
  'Atd.exe': 'Atd',
  'atd-sandbox-helper.exe': 'SandboxHelper',
  'atd-computer-driver.exe': 'ComputerDriver',
};

const inspectMsix = String.raw`
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($env:ATD_VERIFY_MSIX_PATH)
  try {
    $reader = [IO.StreamReader]::new($zip.GetEntry('AppxManifest.xml').Open())
    try {
      $text = $reader.ReadToEnd()
      $document = [xml]$text
      $identity = $document.Package.Identity
      $runtime = $document.Package.Dependencies.PackageDependency
      [ordered]@{
        text = $text
        name = $identity.Name;
        publisher = $identity.Publisher;
        version = $identity.Version;
        arch = $identity.ProcessorArchitecture;
        runtime = if ($runtime) { @{
          name = $runtime.Name; publisher = $runtime.Publisher; version = $runtime.MinVersion;
        } } else { $null };
      } | ConvertTo-Json -Compress
    } finally { $reader.Dispose() }
  } finally { $zip.Dispose() }
`;

const inspectPe = String.raw`
  $document = [xml](Get-Content -Raw -LiteralPath $env:ATD_VERIFY_PE_MANIFEST)
  $identity = $document.SelectSingleNode("//*[local-name()='msix' and namespace-uri()='urn:schemas-microsoft-com:msix.v1']")
  if (!$identity) { throw 'The PE manifest has no msix identity.' }
  @{
    name = $identity.GetAttribute('packageName');
    publisher = $identity.GetAttribute('publisher');
    application = $identity.GetAttribute('applicationId');
  } | ConvertTo-Json -Compress
`;

function versionNumber(value) {
  return value.split('.').reduce((version, part) => version * 65536n + BigInt(part), 0n);
}

async function checkMsix({
  layout,
  filename,
  env,
  arch,
  flavor,
  explorer,
  board,
  name,
  publisher,
}) {
  const inspected = JSON.parse(powershell(inspectMsix, env, { ATD_VERIFY_MSIX_PATH: filename }));
  assert.equal(inspected.arch, arch, `${filename}: wrong package architecture`);
  assert.equal(inspected.name, name, `${filename}: wrong package name`);
  assert.equal(inspected.publisher, publisher, `${filename}: wrong publisher`);
  const expected = await manifest({
    profile: flavor,
    publisher,
    arch,
    version: inspected.version,
    explorer,
    widgets: board,
    widgetDependency: inspected.runtime ? { ...inspected.runtime, arch } : undefined,
  });
  const normalize = (value) => value.replaceAll(/>\s+</g, '><').trim().replaceAll(/\s+/g, ' ');
  assert.equal(
    normalize(inspected.text),
    normalize(expected),
    `${filename}: sparse manifest differs from M7 package, menu, capture, Toast or widget declarations`,
  );
  const tar = platformTool('tar.exe', env);
  for (const asset of ['Logo.png', ...(board ? ['WidgetPreview.png'] : [])]) {
    const name = `Assets/${asset}`;
    const external = await readFile(path.join(layout, name));
    const signature = Buffer.from('89504e470d0a1a0a', 'hex');
    if (external.length < 24 || !external.subarray(0, signature.length).equals(signature))
      throw new Error(`Invalid external PNG asset: ${name}.`);
    const inside = native(tar, ['-xOf', filename, name], env, { encoding: 'buffer' });
    assert.ok(
      inside.stdout.equals(external),
      `${filename}: asset ${name} differs from external layout`,
    );
  }
  return inspected.version;
}

export async function checkPackageIdentity({
  layout,
  arch,
  flavor,
  env,
  temp,
  base,
  explorer,
  widgets,
  signerSubject,
}) {
  const name = flavor === 'debug' ? 'com.junerdd.ai.dev' : 'com.junerdd.ai';
  const publisher =
    flavor === 'debug' ? developmentPublisher : (signerSubject ?? developmentPublisher);
  const common = { layout, env, arch, flavor, name, publisher };
  const baseVersion = await checkMsix({ ...common, filename: base, explorer: false, board: false });
  if (explorer) {
    const explorerVersion = await checkMsix({
      ...common,
      filename: explorer,
      explorer: true,
      board: widgets,
    });
    if (versionNumber(explorerVersion) <= versionNumber(baseVersion))
      throw new Error('The modern sparse package must have a distinct, higher version than base.');
  } else if (widgets) {
    throw new Error('Widgets Board requires the modern sparse package.');
  }
  const mt = await sdkTool('mt.exe');
  for (const [executable, application] of Object.entries(executables)) {
    const xml = path.join(temp, `${application}.manifest`);
    native(
      mt,
      ['-nologo', `-inputresource:${path.join(layout, executable)};#1`, `-out:${xml}`],
      env,
    );
    const found = JSON.parse(powershell(inspectPe, env, { ATD_VERIFY_PE_MANIFEST: xml }));
    assert.deepEqual(
      found,
      { name, publisher, application },
      `${executable}: incorrect PE package identity`,
    );
  }
  console.log(
    `Verified ${name} sparse packages, external PNGs, WGC and three matching PE identities.`,
  );
}
