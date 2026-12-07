param(
  [Parameter(Mandatory)] [string] $Layout,
  [Parameter(Mandatory)] [string] $BaseMsix,
  [string] $ExplorerMsix,
  [string] $PublicCertificate,
  [string] $DevelopmentIdentity,
  [switch] $WidgetsBoard,
  [ValidateSet('Debug','Release')] [string] $Profile = 'Debug',
  [ValidateSet('Modern','Classic')] [Parameter(Mandatory)] [string] $ExpectedMenu,
  [string] $OcrImage
)
$ErrorActionPreference = 'Stop'
if ($env:ATD_M7_ISOLATED_WINDOWS_TEST -cne '1') {
  throw 'Use a disposable Windows test account or VM and set ATD_M7_ISOLATED_WINDOWS_TEST=1.'
}
$root = (Resolve-Path -LiteralPath $Layout).Path
$identity = if ($Profile -eq 'Debug') { 'com.junerdd.ai.dev' } else { 'com.junerdd.ai' }
$verb = if ($Profile -eq 'Debug') { 'AtdDev' } else { 'Atd' }
if (Get-AppxPackage -Name $identity) { throw 'The disposable account already has this Atd package.' }
$paths = @(
  "Registry::HKEY_CURRENT_USER\Software\Classes\*\shell\$verb",
  "Registry::HKEY_CURRENT_USER\Software\Classes\Directory\shell\$verb"
)
foreach ($key in $paths) {
  if (Test-Path -LiteralPath $key) { throw 'The disposable account already has an Atd verb.' }
}
$temp = Join-Path ([IO.Path]::GetTempPath()) ('atd-m7-' + [Guid]::NewGuid().ToString('n'))
$addedCertificate = $null
$attemptedRegistration = $false
$previousData = $env:AI_AGENT_DATA_DIR
$env:AI_AGENT_DATA_DIR = $temp
New-Item -ItemType Directory -Path $temp | Out-Null
$atd = Join-Path $root 'Atd.exe'
$helper = Join-Path $root 'atd-sandbox-helper.exe'

function Invoke-Atd([string[]] $Arguments, [int] $ExpectedExit = 0, [string] $Image = $atd) {
  $out = Join-Path $temp 'atd-stdout'
  $err = Join-Path $temp 'atd-stderr'
  $options = @{
    FilePath=$Image; ArgumentList=($Arguments -join ' '); PassThru=$true; Wait=$true
    RedirectStandardOutput=$out; RedirectStandardError=$err
  }
  $child = Start-Process @options
  if ($child.ExitCode -ne $ExpectedExit) {
    throw "Unexpected Atd exit code $($child.ExitCode): $(Get-Content -Raw -LiteralPath $err)"
  }
  Get-Content -Raw -LiteralPath $out -ErrorAction SilentlyContinue
}

function Get-MsixIdentity([string] $Archive) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Archive).Path)
  try {
    $reader = [IO.StreamReader]::new($zip.GetEntry('AppxManifest.xml').Open())
    try { ([xml]$reader.ReadToEnd()).Package.Identity }
    finally { $reader.Dispose() }
  } finally { $zip.Dispose() }
}

function Get-DerSha256($Certificate) {
  $sha256 = [Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha256.ComputeHash($Certificate.RawData)).Replace('-', '') }
  finally { $sha256.Dispose() }
}

function Remove-FixturePackage {
  $installed = Get-AppxPackage -Name $identity
  if ($installed) {
    Remove-AppxPackage -Package $installed.PackageFullName -ErrorAction Stop
  }
  if (Get-AppxPackage -Name $identity) { throw 'External removal left a registered Atd package.' }
}

function Unregister-Atd {
  try {
    Invoke-Atd @('--unregister-system-integration') | Out-Null
  } catch {
    if ($_.Exception.Message -notmatch '80073D02') { throw }
    Write-Output 'The identity-bearing Atd.exe returned ERROR_PACKAGES_IN_USE. Testing external removal.'
    Remove-FixturePackage
    Invoke-Atd @('--unregister-system-integration') | Out-Null
  }
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class AtdM7ProcessIdentity {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  public static extern int GetApplicationUserModelId(IntPtr handle, ref uint length, StringBuilder buffer);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  public static extern int GetPackageFullName(IntPtr handle, ref uint length, StringBuilder buffer);
}
'@

try {
  if ($Profile -ceq 'Debug') {
    if (!$PublicCertificate) { throw 'Supply the pinned development public certificate for Debug.' }
    $publicPath = (Resolve-Path -LiteralPath $PublicCertificate).Path
    if (!$DevelopmentIdentity) { $DevelopmentIdentity = Join-Path (Split-Path $publicPath) 'identity.json' }
    $pinned = Get-Content -Raw -LiteralPath $DevelopmentIdentity | ConvertFrom-Json
    $certificate = [Security.Cryptography.X509Certificates.X509Certificate2]::new($publicPath)
    if ($pinned.Sha256 -cnotmatch '^[0-9A-F]{64}$' -or $pinned.Thumbprint -cnotmatch '^[0-9A-F]{40}$' -or
        $certificate.Subject -cne 'CN=Atd Windows Local Development' -or
        (Get-DerSha256 $certificate) -cne $pinned.Sha256 -or $certificate.Thumbprint -cne $pinned.Thumbprint) {
      throw 'The development public certificate differs from the pinned signing identity.'
    }
    if (-not (Test-Path -LiteralPath "Cert:\CurrentUser\TrustedPeople\$($certificate.Thumbprint)")) {
      Import-Certificate -FilePath $PublicCertificate -CertStoreLocation 'Cert:\CurrentUser\TrustedPeople' | Out-Null
      $addedCertificate = $certificate.Thumbprint
    }
  } elseif ($PublicCertificate -or $DevelopmentIdentity) {
    throw 'Use the release trust chain for Release builds.'
  }

  foreach ($asset in @('Logo.png') + $(if ($WidgetsBoard) { @('WidgetPreview.png') } else { @() })) {
    $png = [IO.File]::ReadAllBytes((Join-Path $root ('Assets\' + $asset)))
    if ($png.Length -lt 24 -or [BitConverter]::ToString($png, 0, 8) -cne '89-50-4E-47-0D-0A-1A-0A') {
      throw "The external asset is missing a PNG header: $asset."
    }
  }

  $executables = @('Atd.exe', 'atd-sandbox-helper.exe', 'atd-computer-driver.exe', 'atd_explorer_ext.dll')
  foreach ($name in $executables) {
    $signature = Get-AuthenticodeSignature -FilePath (Join-Path $root $name)
    if ($signature.Status -ne 'Valid') { throw "$name signature is $($signature.Status)." }
    if ($Profile -ceq 'Debug' -and
        ((Get-DerSha256 $signature.SignerCertificate) -cne $pinned.Sha256 -or
        $signature.SignerCertificate.Thumbprint -cne $pinned.Thumbprint)) {
      throw "$name signer differs from the pinned development certificate."
    }
  }

  $registration = @('--register-system-integration', ('"' + (Resolve-Path -LiteralPath $BaseMsix).Path + '"'))
  if ($ExplorerMsix) { $registration += ('"' + (Resolve-Path -LiteralPath $ExplorerMsix).Path + '"') }
  $attemptedRegistration = $true
  Invoke-Atd $registration | Out-Null
  Invoke-Atd $registration | Out-Null
  $probe = Invoke-Atd @('--probe-system-integration') | ConvertFrom-Json
  if (!$probe.baseRegistered -or $probe.modernExplorer -ne ($ExpectedMenu -ceq 'Modern')) {
    throw "Wrong package or menu capability: $($probe | ConvertTo-Json -Compress)"
  }
  $system = Get-AppxPackage -Name $identity
  $expectedIdentity = Get-MsixIdentity $(if ($ExpectedMenu -ceq 'Modern') { $ExplorerMsix } else { $BaseMsix })
  if ($system.PackageFullName -cne $probe.packageFullName -or
      $system.Version.ToString() -cne $expectedIdentity.Version -or
      $system.Architecture.ToString() -ine $expectedIdentity.ProcessorArchitecture -or
      $system.Publisher -cne $expectedIdentity.Publisher -or
      (Resolve-Path -LiteralPath $probe.externalRoot).Path -ine $root) {
    throw 'Windows registered a different package or external path.'
  }
  if ($ExpectedMenu -ceq 'Modern') {
    Invoke-Atd @($registration[0], $registration[1]) 1 | Out-Null
    if ((Get-AppxPackage -Name $identity).PackageFullName -cne $probe.packageFullName) {
      throw 'A request for the lower base version replaced the existing modern package.'
    }
    $rival = Join-Path $temp 'other-install'
    New-Item -ItemType Directory -Path $rival | Out-Null
    $rivalAtd = Join-Path $rival 'Atd.exe'
    Copy-Item -LiteralPath $atd -Destination $rivalAtd
    Invoke-Atd @('--register-system-integration') 1 $rivalAtd | Out-Null
    if ((Get-AppxPackage -Name $identity).PackageFullName -cne $probe.packageFullName) {
      throw 'An Atd.exe in another folder changed the actual package registration.'
    }
  }
  foreach ($key in $paths) {
    $exists = Test-Path -LiteralPath $key
    if ($exists -ne ($ExpectedMenu -ceq 'Classic')) { throw "Wrong classic verb presence: $key." }
    if ($exists) {
      if ((Get-ItemProperty -LiteralPath $key).MultiSelectModel -cne 'Player') { throw 'Wrong Explorer selection mode.' }
      if ((Get-Item -LiteralPath "$key\command").GetValue('') -cne ('"' + $atd + '" --add-file "%1"')) {
        throw 'The verb does not open the staged shell.'
      }
    }
  }

  $ocr = & $helper ocr-status | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $ocr.appUserModelId -cne ($system.PackageFamilyName + '!SandboxHelper') -or
      $ocr.packageFullName -cne $system.PackageFullName -or @($ocr.languages).Count -lt 1) {
    throw 'The actual helper has the wrong package identity or no OCR recognizer.'
  }
  $driverConfig = [Diagnostics.ProcessStartInfo]::new((Join-Path $root 'atd-computer-driver.exe'))
  $driverConfig.UseShellExecute = $false
  $driverConfig.RedirectStandardInput = $true
  $driverConfig.RedirectStandardOutput = $true
  $driverConfig.CreateNoWindow = $true
  $driver = [Diagnostics.Process]::Start($driverConfig)
  try {
    [uint32]$length = 0
    if ([AtdM7ProcessIdentity]::GetPackageFullName($driver.Handle, [ref]$length, $null) -ne 122) {
      throw 'The running driver has no package full name.'
    }
    $buffer = [Text.StringBuilder]::new([int]$length)
    if ([AtdM7ProcessIdentity]::GetPackageFullName($driver.Handle, [ref]$length, $buffer) -ne 0 -or
        $buffer.ToString() -cne $system.PackageFullName) {
      throw 'The running driver does not share the intended package registration.'
    }
    $length = 0
    if ([AtdM7ProcessIdentity]::GetApplicationUserModelId($driver.Handle, [ref]$length, $null) -ne 122) {
      throw 'The running driver has no application identity.'
    }
    $buffer = [Text.StringBuilder]::new([int]$length)
    if ([AtdM7ProcessIdentity]::GetApplicationUserModelId($driver.Handle, [ref]$length, $buffer) -ne 0 -or
        $buffer.ToString() -cne ($system.PackageFamilyName + '!ComputerDriver')) {
      throw 'The running driver has a different application identity.'
    }
  } finally {
    $driver.StandardInput.Close()
    if (-not $driver.WaitForExit(5000)) { $driver.Kill() }
    $driver.Dispose()
  }
  if ($OcrImage) {
    $result = & $helper image-ocr (Resolve-Path -LiteralPath $OcrImage).Path | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or ($result | ConvertTo-Json -Depth 12 -Compress) -notmatch 'ATD\s+FIXTURE') {
      throw 'The helper did not recognize the supplied ATD FIXTURE text image.'
    }
  }

  Unregister-Atd
  Invoke-Atd @('--unregister-system-integration') | Out-Null
  if (Get-AppxPackage -Name $identity) { throw 'The package survived idempotent unregistration.' }
  foreach ($key in $paths) {
    if (Test-Path -LiteralPath $key) { throw "The owned classic verb survived unregistration: $key." }
  }
  Write-Output "Package identity, Authenticode, OCR and $ExpectedMenu registration assertions passed."
} finally {
  try {
    if ($attemptedRegistration) {
      Remove-FixturePackage
      Invoke-Atd @('--unregister-system-integration') | Out-Null
    }
  } finally {
    if ($addedCertificate) {
      Remove-Item -LiteralPath "Cert:\CurrentUser\TrustedPeople\$addedCertificate"
    }
    $env:AI_AGENT_DATA_DIR = $previousData
    Remove-Item -Recurse -Force -LiteralPath $temp
  }
}
