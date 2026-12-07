import { execFile, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify, parseArgs } from 'node:util';
import {
  developmentPublisher,
  manifest,
  microsoftPublisher,
} from '../packaging/sparse-msix/manifest.mjs';

const exec = promisify(execFile);
const unsignedFiles = new Set([
  'Atd.exe',
  'atd-sandbox-helper.exe',
  'atd-computer-driver.exe',
  'atd_explorer_ext.dll',
]);

const script = String.raw`
$ErrorActionPreference = 'Stop'
$state = $env:ATD_DEV_SIGNING_STATE
$subject = $env:ATD_DEV_SIGNING_SUBJECT
$ownership = [Threading.Mutex]::new($false, 'Local\Atd.Windows.DevSigning')
try {
  try { $locked = $ownership.WaitOne([TimeSpan]::FromSeconds(30)) }
  catch [Threading.AbandonedMutexException] { $locked = $true }
  if (!$locked) { throw 'Timed out locking the Atd development signing identity.' }
  try {
    $receipt = Join-Path $state 'identity.json'
    if (Test-Path -LiteralPath $receipt) {
      $pinned = Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json
      if ($pinned.Thumbprint -cnotmatch '^[0-9A-F]{40}$') { throw 'Invalid development identity receipt.' }
      $cert = Get-Item -LiteralPath ('Cert:\CurrentUser\My\' + $pinned.Thumbprint)
      $fingerprint = $cert.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
      if ($fingerprint -cne $pinned.Sha256) { throw 'Development signing certificate differs from its receipt.' }
    } else {
      $issued = @(Get-ChildItem Cert:\CurrentUser\My | Where-Object Subject -eq $subject)
      if ($issued.Count -gt 1) { throw 'More than one Atd development signing identity exists.' }
      if ($issued.Count -eq 1) { $cert = $issued[0] }
      else {
        $options = @{
          Subject=$subject; Type='CodeSigningCert'; KeyAlgorithm='RSA'; KeyLength=3072
          HashAlgorithm='SHA256'; KeyExportPolicy='NonExportable'
          CertStoreLocation='Cert:\CurrentUser\My'; NotAfter=((Get-Date).AddYears(3))
        }
        $cert = New-SelfSignedCertificate @options
      }
      $fingerprint = $cert.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
    }
    if (!$cert.HasPrivateKey -or $cert.Subject -cne $subject -or
        $cert.NotBefore -gt (Get-Date) -or $cert.NotAfter -le (Get-Date)) {
      throw 'The Atd development signing identity is missing its key, expired, or has a different subject.'
    }
    $identity = @{Thumbprint=$cert.Thumbprint; Sha256=$fingerprint} | ConvertTo-Json -Compress
    if (!(Test-Path -LiteralPath $receipt)) {
      $temporary = Join-Path $state ('identity-' + [Guid]::NewGuid() + '.tmp')
      [IO.File]::WriteAllText($temporary, $identity)
      [IO.File]::Move($temporary, $receipt)
    }
    [IO.File]::WriteAllBytes((Join-Path $state 'AtdDevelopment.cer'), $cert.RawData)
    $identity
  } finally { $ownership.ReleaseMutex() }
} finally { $ownership.Dispose() }
`;

function run(program, args, { env = process.env, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env, signal, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${program} exited with status ${code}.`));
    });
  });
}

async function identity(state, signal) {
  await mkdir(state, { recursive: true });
  const { stdout } = await exec(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    {
      env: {
        ...process.env,
        ATD_DEV_SIGNING_STATE: state,
        ATD_DEV_SIGNING_SUBJECT: developmentPublisher,
      },
      signal,
      windowsHide: true,
    },
  );
  const { Thumbprint: thumbprint, Sha256: sha256 } = JSON.parse(stdout);
  const publicFile = path.join(state, 'AtdDevelopment.cer');
  const cert = new X509Certificate(await readFile(publicFile));
  if (
    cert.subject !== developmentPublisher ||
    createHash('sha1').update(cert.raw).digest('hex') !== thumbprint.toLowerCase() ||
    createHash('sha256').update(cert.raw).digest('hex') !== sha256.toLowerCase()
  ) {
    throw new Error(
      'The exported public certificate does not match the pinned development identity.',
    );
  }
  return { thumbprint, pin: sha256.toLowerCase(), publicFile };
}

export async function pack({
  manifestOptions,
  output,
  icon,
  pickerImage,
  makeappx = 'makeappx.exe',
  signal,
}) {
  await mkdir(path.dirname(output), { recursive: true });
  const temporary = await mkdtemp(path.join(path.dirname(output), '.atd-msix-'));
  try {
    const assets = path.join(temporary, 'Assets');
    await mkdir(assets);
    await copyFile(icon, path.join(assets, 'Logo.png'));
    if (manifestOptions.widgets) {
      if (!pickerImage) throw new Error('Use the canonical Widgets Board picker image.');
      await copyFile(pickerImage, path.join(assets, 'WidgetPreview.png'));
    }
    await writeFile(path.join(temporary, 'AppxManifest.xml'), await manifest(manifestOptions));
    await run(makeappx, ['pack', '/o', '/nv', '/d', temporary, '/p', output], { signal });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function widgetsFramework(arch, signal) {
  const query = String.raw`$ErrorActionPreference='Stop'
    @(Get-AppxPackage -Name Microsoft.WindowsAppRuntime.2 -PackageTypeFilter Framework |
      Where-Object { $_.Architecture.ToString().ToLowerInvariant() -eq $env:ATD_WIDGET_RUNTIME_ARCH -and $_.PublisherId -eq '8wekyb3d8bbwe' } |
      Sort-Object Version -Descending |
      Select-Object -First 1 Name, Publisher, @{Name='Version'; Expression={$_.Version.ToString()}}) |
      ConvertTo-Json -Compress`;
  const { stdout } = await exec(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(query, 'utf16le').toString('base64'),
    ],
    { env: { ...process.env, ATD_WIDGET_RUNTIME_ARCH: arch }, signal, windowsHide: true },
  );
  const found = JSON.parse(stdout.trim() || 'null');
  const pkg = Array.isArray(found) ? found[0] : found;
  if (pkg?.Name !== 'Microsoft.WindowsAppRuntime.2' || pkg.Publisher !== microsoftPublisher)
    throw new Error(
      `Install the official Windows App SDK 2 framework for ${arch} before building Widgets Board.`,
    );
  return { name: pkg.Name, publisher: pkg.Publisher, version: pkg.Version, arch };
}

export async function signedDevelopment({
  state,
  version,
  makeappx,
  signtool = 'signtool.exe',
  signal,
  widgetsBoard = false,
  pickerImage,
}) {
  if (process.platform !== 'win32')
    throw new Error('The development signing workflow requires Windows.');
  const arch =
    process.env.CARGO_BUILD_TARGET?.startsWith('aarch64') ||
    (!process.env.CARGO_BUILD_TARGET && process.arch === 'arm64')
      ? 'arm64'
      : 'x64';
  const widgetDependency = widgetsBoard ? await widgetsFramework(arch, signal) : undefined;
  if (widgetsBoard && !pickerImage)
    throw new Error('Use --picker-preview with the canonical Widgets Board picker PNG.');
  const { thumbprint, pin, publicFile } = await identity(state, signal);
  const sign = (file) =>
    run(signtool, ['sign', '/s', 'My', '/sha1', thumbprint, '/fd', 'SHA256', file], { signal });
  const { build, root } = await import('./build.mjs');
  const layout = await build({
    signal,
    widgetsBoard,
    developmentSigning: {
      pin,
      async sign(staged, basename) {
        if (unsignedFiles.has(basename)) await sign(staged);
      },
    },
  });
  const icon = path.join(root, 'packages/ui/src/assets/brands/atd/app-icon-dev.png');
  const outputDir = path.join(layout, 'system-integration');
  const profile = 'debug';
  for (const explorer of [false, true]) {
    const output = path.join(outputDir, explorer ? 'AtdDev.Explorer.msix' : 'AtdDev.Base.msix');
    await pack({
      manifestOptions: {
        profile,
        publisher: developmentPublisher,
        explorer,
        arch,
        version: `${version}.${explorer ? (widgetsBoard ? 2 : 1) : 0}`,
        widgets: widgetsBoard && explorer,
        widgetDependency,
      },
      output,
      icon,
      pickerImage,
      makeappx,
      signal,
    });
    await sign(output);
    console.log(output);
  }
  console.log(`Development public certificate: ${publicFile}`);
  return layout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      'state-dir': { type: 'string' },
      version: { type: 'string' },
      makeappx: { type: 'string' },
      signtool: { type: 'string' },
      'widgets-board': { type: 'boolean' },
      'picker-preview': { type: 'string' },
    },
  });
  if (process.platform !== 'win32')
    throw new Error('The development signing workflow requires Windows.');
  const state =
    values['state-dir'] ??
    path.join(process.env.LOCALAPPDATA, 'Atd Development', 'Windows Signing');
  const readVersion = async () =>
    JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version;
  const version = values.version ?? (await readVersion()).split('-')[0];
  if (!path.isAbsolute(state) || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version))
    throw new Error('Use an absolute signing state path and a three-part Windows version.');
  await signedDevelopment({
    state,
    version,
    makeappx: values.makeappx,
    signtool: values.signtool,
    widgetsBoard: values['widgets-board'],
    pickerImage: values['picker-preview'],
  });
}
