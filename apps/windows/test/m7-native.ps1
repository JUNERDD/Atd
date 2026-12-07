param(
  [Parameter(Mandatory)] [string] $Layout,
  [Parameter(Mandatory)] [string] $BaseMsix,
  [string] $ExplorerMsix,
  [string] $PublicCertificate,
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

function Invoke-Atd([string[]] $Arguments, [int] $ExpectedExit = 0) {
  $out = Join-Path $temp 'atd-stdout'
  $err = Join-Path $temp 'atd-stderr'
  $options = @{
    FilePath=$atd; ArgumentList=($Arguments -join ' '); PassThru=$true; Wait=$true
    RedirectStandardOutput=$out; RedirectStandardError=$err
  }
  $child = Start-Process @options
  if ($child.ExitCode -ne $ExpectedExit) {
    throw "Unexpected Atd exit code $($child.ExitCode): $(Get-Content -Raw -LiteralPath $err)"
  }
  Get-Content -Raw -LiteralPath $out -ErrorAction SilentlyContinue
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
  if ($PublicCertificate) {
    if ($Profile -cne 'Debug') { throw 'Use the release trust chain for Release builds.' }
    $certificate = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
      (Resolve-Path -LiteralPath $PublicCertificate).Path
    )
    if ($certificate.Subject -cne 'CN=Atd Windows Local Development') { throw 'Unexpected development subject.' }
    if (-not (Test-Path -LiteralPath "Cert:\CurrentUser\TrustedPeople\$($certificate.Thumbprint)")) {
      Import-Certificate -FilePath $PublicCertificate -CertStoreLocation 'Cert:\CurrentUser\TrustedPeople' | Out-Null
      $addedCertificate = $certificate.Thumbprint
    }
  }

  $executables = @('Atd.exe', 'atd-sandbox-helper.exe', 'atd-computer-driver.exe', 'atd_explorer_ext.dll')
  foreach ($name in $executables) {
    $signature = Get-AuthenticodeSignature -FilePath (Join-Path $root $name)
    if ($signature.Status -ne 'Valid') { throw "$name signature is $($signature.Status)." }
    if ($Profile -eq 'Debug' -and $signature.SignerCertificate.Subject -cne 'CN=Atd Windows Local Development') {
      throw "$name does not carry the expected development signature."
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
  if ($system.PackageFullName -cne $probe.packageFullName -or
      (Resolve-Path -LiteralPath $probe.externalRoot).Path -ine $root) {
    throw 'Windows registered a different package or external path.'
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

  Invoke-Atd @('--unregister-system-integration') | Out-Null
  Invoke-Atd @('--unregister-system-integration') | Out-Null
  if (Get-AppxPackage -Name $identity) { throw 'The package survived idempotent unregistration.' }
  foreach ($key in $paths) {
    if (Test-Path -LiteralPath $key) { throw "The owned classic verb survived unregistration: $key." }
  }
  Write-Output "Package identity, Authenticode, OCR and $ExpectedMenu registration assertions passed."
} finally {
  try {
    if ($attemptedRegistration) {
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
