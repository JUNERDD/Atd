param(
  [ValidateSet('x64','arm64')] [Parameter(Mandatory)] [string] $Arch,
  [string] $Picker
)
$ErrorActionPreference = 'Stop'
if ($env:ATD_WINDOWS_ISOLATED_TESTS -cne '1') {
  throw 'Build and inspect the temporary Board signing identity in a disposable Windows account.'
}
if (Get-ChildItem Cert:\CurrentUser\My | Where-Object Subject -ceq 'CN=Atd Windows Local Development') {
  throw 'The isolated test account already holds an Atd development certificate.'
}
if (Get-AppxPackage -Name com.junerdd.ai.dev) {
  throw 'The isolated account already has the Atd development package.'
}
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('atd-board-' + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
$state = Join-Path $tmp 'identity'
$installer = Join-Path $tmp 'WindowsAppRuntimeInstall.exe'
$identity = $null
try {
  # Microsoft.WindowsAppSDK 2.1.3 uses the Widgets 2.0.5 metadata pinned by
  # the product. The runtime installer below is the official 2.1.3 redistributable.
  Invoke-WebRequest -Uri "https://aka.ms/windowsappsdk/2.1/2.1.3/windowsappruntimeinstall-$Arch.exe" -OutFile $installer
  & (Join-Path $PSScriptRoot '../../packaging/release/verify-signer.ps1') -File $installer -Microsoft
  $p = Start-Process -PassThru -FilePath $installer -ArgumentList '--quiet'
  try {
    if (!$p.WaitForExit(120000)) { $p.Kill($true); throw 'Windows App SDK installation timed out.' }
    if ($p.ExitCode -ne 0) { throw "Windows App SDK 2.1.3 installer exited $($p.ExitCode)." }
  } finally {
    $p.Dispose()
  }
  $framework = Get-AppxPackage -Name Microsoft.WindowsAppRuntime.2 -PackageTypeFilter Framework |
    Where-Object { $_.Architecture.ToString() -ieq $Arch -and $_.PublisherId -ceq '8wekyb3d8bbwe' } |
    Sort-Object Version -Descending | Select-Object -First 1
  if (!$framework) { throw 'The matching Microsoft Windows App SDK framework was not installed.' }

  if (!$Picker) {
    # Fixture pixels only. Attended validation uses the canonical Widgets Board preview.
    $Picker = 'packages/ui/src/assets/brands/atd/app-icon.png'
  }
  $Picker = (Resolve-Path -LiteralPath $Picker).Path
  node apps/windows/scripts/development-signing.mjs --state-dir $state --widgets-board --picker-preview $Picker
  if ($LASTEXITCODE -ne 0) { throw 'The actual opt-in Debug build and signing did not finish.' }
  $identity = Get-Content -Raw -LiteralPath (Join-Path $state 'identity.json') | ConvertFrom-Json
  $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'target' }
  $layout = Join-Path $target 'windows-app\debug'
  foreach ($name in @('Atd.exe', 'atd-computer-driver.exe', 'atd-sandbox-helper.exe', 'atd_explorer_ext.dll',
                      'system-integration\AtdDev.Base.msix', 'system-integration\AtdDev.Explorer.msix')) {
    $signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $layout $name)
    if ($signature.SignerCertificate.Thumbprint -cne $identity.Thumbprint -or
        $signature.SignerCertificate.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -cne $identity.Sha256) {
      throw "The temporary Board signing leaf differs for $name."
    }
  }
  $base = Join-Path $layout 'system-integration\AtdDev.Base.msix'
  $modern = Join-Path $layout 'system-integration\AtdDev.Explorer.msix'
  & makeappx.exe unpack /o /nv /p $modern /d (Join-Path $tmp 'modern')
  if ($LASTEXITCODE -ne 0) { throw 'The signed Board sparse package cannot be unpacked.' }
  & makeappx.exe unpack /o /nv /p $base /d (Join-Path $tmp 'base')
  if ($LASTEXITCODE -ne 0) { throw 'The signed base sparse package cannot be unpacked.' }
  $xml = Get-Content -Raw -LiteralPath (Join-Path $tmp 'modern\AppxManifest.xml')
  $baseXml = Get-Content -Raw -LiteralPath (Join-Path $tmp 'base\AppxManifest.xml')
  if ($xml -notmatch 'Name="com.microsoft.windows.widgets"' -or $baseXml -match 'Name="com.microsoft.windows.widgets"' -or
      $xml -notmatch ('Microsoft.WindowsAppRuntime.2" MinVersion="' + [regex]::Escape($framework.Version.ToString()) + '"') -or
      (Get-FileHash -LiteralPath (Join-Path $layout 'Assets\WidgetPreview.png')).Hash -cne
      (Get-FileHash -LiteralPath (Join-Path $tmp 'modern\Assets\WidgetPreview.png')).Hash) {
    throw 'The packaged Board dependency or preview does not match the signed native build.'
  }
  Write-Host "Native Board binaries, separate signed MSIX variants, fixture preview and $($framework.PackageFullName) verified."
  Write-Host 'Opening Win+W, installing the provider, and checking the canonical picker preview remain attended.'
} finally {
  if (!$identity -and (Test-Path -LiteralPath (Join-Path $state 'identity.json'))) {
    $identity = Get-Content -Raw -LiteralPath (Join-Path $state 'identity.json') | ConvertFrom-Json
  }
  if ($identity) { Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($identity.Thumbprint)" -Force }
  Remove-Item -LiteralPath $tmp -Recurse -Force
}
