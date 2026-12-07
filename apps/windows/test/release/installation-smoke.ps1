param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $FullPackage,
  [Parameter(Mandatory)] [string] $Version,
  [Parameter(Mandatory)] [string] $Leaf,
  [Parameter(Mandatory)] [ValidatePattern('^[0-9abcdefghjkmnpqrstvwxyz]{13}\z')] [string] $PublisherId,
  [Parameter(Mandatory)] [string] $EvidenceReport,
  [Parameter(Mandatory)] [string] $CandidateLayout,
  [ValidateSet('verified', 'none-available', 'disabled')] [string] $PreviousLookup = 'none-available',
  [string] $NextBase,
  [string] $FallbackBase,
  [string] $PreviousSetup,
  [string] $PreviousVersion,
  [string] $PreviousLeaf,
  [string] $PreviousCandidateLayout,
  [string] $UpgradePackage,
  [string] $UpgradeEvidenceDirectory,
  [ValidateSet('Full','Delta')] [string] $R2Route,
  [ValidatePattern('^[1-9][0-9]{0,19}-[1-9][0-9]{0,5}\z')] [string] $RehearsalRun,
  [switch] $OperatorConfirmation,
  [switch] $RequireUpgrade
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'fixture-directory.ps1')
if ($env:ATD_WINDOWS_ISOLATED_TESTS -cne '1' -or $env:OS -cne 'Windows_NT') {
  throw 'Run against a disposable Windows account.'
}
$local = [Environment]::GetFolderPath('LocalApplicationData')
$place = Join-Path $local 'Atd'
$layout = Join-Path $place 'current'
$exe = Join-Path $layout 'Atd.exe'
$integrator = Join-Path $layout 'atd-install-integration.exe'
$arp = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Atd'
$family = 'com.junerdd.ai'
$hostName = 'com.junerdd.atd.chrome'
$chromeKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
$edgeKey = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName"
$manifestRoot = Join-Path $local 'com.junerdd.ai\NativeMessagingHosts'
$hostManifest = Join-Path $manifestRoot "$hostName.json"
$createdHostFixtures = $false
$work = Join-Path ([IO.Path]::GetTempPath()) ('atd-installed-' + [guid]::NewGuid())
if ((Test-Path -LiteralPath $place) -or (Test-Path -LiteralPath $arp) -or
    (Test-Path -LiteralPath $chromeKey) -or (Test-Path -LiteralPath $edgeKey) -or
    (Test-Path -LiteralPath $hostManifest) -or
    (Get-AppxPackage -Name $family) -or (Get-Process -Name Atd -ErrorAction SilentlyContinue)) {
  throw 'The release test account already owns an Atd installation or process.'
}
if ([bool]$PreviousSetup -ne ($PreviousLookup -ceq 'verified')) {
  throw 'Previous lookup provenance is inconsistent with the previous signed installer.'
}
if ($PreviousSetup -and (!$PreviousLeaf -or !$PreviousVersion -or !$PreviousCandidateLayout -or !$UpgradePackage -or !$UpgradeEvidenceDirectory)) {
  throw 'Pass the signed previous installer, its identity, and the complete target update evidence.'
}
if ([bool]$R2Route -ne [bool]$RehearsalRun -or ($R2Route -and !$RequireUpgrade)) {
  throw 'R2 rehearsal requires the matching compiled run, a real predecessor and a confirmed upgrade.'
}
if ($RequireUpgrade -and (!$PreviousSetup -or ![Environment]::UserInteractive)) {
  throw 'The installed handoff requires a signed previous installer and interactive Windows fixture desktop.'
}
New-Item -ItemType Directory -Path $work | Out-Null
$env:AI_AGENT_DATA_DIR = Join-Path $work 'data'
$env:AI_ATD_HOME = Join-Path $work 'atd'
New-Item -ItemType Directory -Path $env:AI_AGENT_DATA_DIR | Out-Null
$sentinel = Join-Path $env:AI_AGENT_DATA_DIR 'keep-user-data'
Set-Content -LiteralPath $sentinel -Value 'fixture'

function Invoke-Checked([string] $Image, [string[]] $Arguments, [int] $ExpectedExit = 0) {
  $start = [Diagnostics.ProcessStartInfo]::new($Image)
  $start.UseShellExecute = $false
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  foreach ($arg in $Arguments) { $start.ArgumentList.Add($arg) }
  $process = [Diagnostics.Process]::Start($start)
  try {
    $output = $process.StandardOutput.ReadToEndAsync()
    $errorOutput = $process.StandardError.ReadToEndAsync()
    if (!$process.WaitForExit(180000)) {
      $process.Kill($true)
      throw "$Image did not exit in three minutes."
    }
    Write-Host "$Image -> $($process.ExitCode)"
    $stderr = $errorOutput.GetAwaiter().GetResult()
    if ($stderr) { Write-Host $stderr }
    if ($process.ExitCode -ne $ExpectedExit) { throw "Expected exit $ExpectedExit, actual $($process.ExitCode)." }
    $output.GetAwaiter().GetResult()
  } finally {
    $process.Dispose()
  }
}

function Get-ExpectedSparseIdentity([string] $Candidate, [bool] $Modern) {
  $name = if ($Modern) { 'Atd.Explorer.msix' } else { 'Atd.Base.msix' }
  $archive = [IO.Compression.ZipFile]::OpenRead((Join-Path $Candidate $name))
  try {
    $read = [IO.StreamReader]::new($archive.GetEntry('AppxManifest.xml').Open())
    try { [xml]$manifest = $read.ReadToEnd() } finally { $read.Dispose() }
    $identity = $manifest.Package.Identity
    $resource = [string]$identity.ResourceId
    if ($identity.Name -cne $family -or $identity.Publisher -cne $env:ATD_AZURE_PUBLISHER_SUBJECT -or
        $identity.ProcessorArchitecture -cne (node -p 'process.arch').Trim() -or
        $identity.Version -cnotmatch '^([0-9]+\.){3}[0-9]+$') {
      throw "The installed signed $name does not declare the expected package identity."
    }
    return @{
      name = [string]$identity.Name
      publisher = [string]$identity.Publisher
      version = [string]$identity.Version
      architecture = [string]$identity.ProcessorArchitecture
      resourceId = $resource
      publisherId = $PublisherId
      fullName = "$($identity.Name)_$($identity.Version)_$($identity.ProcessorArchitecture)_${resource}_$PublisherId"
    }
  } finally { $archive.Dispose() }
}

function Confirm-Install([string] $Release, [string] $Signer, [string] $Candidate) {
  $state = Invoke-Checked $exe @('--probe-system-integration') | ConvertFrom-Json
  $runtime = @(Get-AppxPackage -Name $family)
  if ($runtime.Count -ne 1 -or !$state.baseRegistered -or
      $runtime[0].PackageFullName -cne $state.packageFullName -or
      !(Test-InstalledDirectory $state.externalRoot $layout)) {
    throw 'The running shell did not report the installed package and correct ExternalLocation.'
  }
  $wanted = Get-ExpectedSparseIdentity $Candidate $state.modernExplorer
  if ($runtime[0].PackageFullName -cne $wanted.fullName -or $runtime[0].Name -cne $wanted.name -or
      $runtime[0].Publisher -cne $wanted.publisher -or $runtime[0].PublisherId -cne $wanted.publisherId -or
      $runtime[0].Version.ToString() -cne $wanted.version -or
      $runtime[0].Architecture.ToString() -ine $wanted.architecture -or
      [string]$runtime[0].ResourceId -cne $wanted.resourceId) {
    throw "Windows registered $($runtime[0].PackageFullName), expected the signed sparse identity $($wanted.fullName)."
  }
  if (!(Test-Path -LiteralPath (Join-Path $layout 'Assets\Logo.png') -PathType Leaf)) {
    throw 'The advertised sparse-package artwork is absent from external content.'
  }
  $manifest = [xml](Get-Content -Raw -LiteralPath (Join-Path $layout 'sq.version'))
  if ($manifest.package.metadata.version -cne $Release) { throw 'Unexpected installed Velopack version.' }
  $signingVerifier = Join-Path $PSScriptRoot '../../packaging/release/verify-signer.ps1'
  foreach ($name in @('Atd.exe', 'Atd.Base.msix', 'Atd.Explorer.msix', 'atd-install-integration.exe', 'atd-computer-driver.exe',
                      'atd-sandbox-helper.exe', 'atd-chrome-host.exe', 'bin\atd.exe')) {
    & $signingVerifier -File (Join-Path $layout $name) -Leaf $Signer
  }
  foreach ($name in @('Atd.exe', 'Atd.Base.msix', 'Atd.Explorer.msix', 'atd-install-integration.exe')) {
    $actual = (Get-FileHash -LiteralPath (Join-Path $layout $name) -Algorithm SHA256).Hash
    $expected = (Get-FileHash -LiteralPath (Join-Path $Candidate $name) -Algorithm SHA256).Hash
    if ($actual -cne $expected) { throw "The installed $name does not match the signed candidate payload bytes." }
  }
  & $signingVerifier -File (Join-Path $place 'Update.exe') -Leaf $Signer
  $registration = Get-ItemProperty -LiteralPath $arp
  if (!$registration.InstallLocation -or
      $registration.UninstallString -notmatch '(?i)powershell\.exe.+-NoProfile.+-Command' -or
      $registration.QuietUninstallString -notmatch '(?i)powershell\.exe.+-NoProfile.+-Command') {
    throw 'Windows ARP does not point to the owned uninstall command.'
  }
  [xml]$packageManifest = Get-AppxPackageManifest -Package $runtime[0].PackageFullName
  $clsid = '{FEB6A73F-7947-4097-BE7F-4733D934AC88}'
  $toast = $packageManifest.SelectSingleNode("//*[local-name()='ToastNotificationActivation']")
  if (!$toast -or ([guid]$toast.ToastActivatorCLSID) -ne ([guid]$clsid)) {
    throw 'The effective Windows registration lacks the released Toast activator.'
  }
  $localServer = "HKCU:\Software\Classes\CLSID\$clsid\LocalServer32"
  if (Test-Path -LiteralPath $localServer) {
    $command = (Get-Item -LiteralPath $localServer).GetValue('')
    if ($command -ine ('"' + $exe + '" -Embedding')) { throw 'A per-user Toast registration belongs to another shell.' }
  }
  $startPrograms = [Environment]::GetFolderPath('Programs')
  $shortcut = Join-Path $startPrograms 'Atd.lnk'
  if (!(Test-Path -LiteralPath $shortcut -PathType Leaf)) { throw 'The per-user Start Menu shortcut is missing.' }
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($shortcut)
  if (!(Test-Path -LiteralPath $link.TargetPath -PathType Leaf) -or
      !$link.TargetPath.StartsWith($place + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The Start Menu shortcut targets a different installation.'
  }
  $view = (New-Object -ComObject Shell.Application).NameSpace($startPrograms).ParseName('Atd.lnk')
  $aumid = $view.ExtendedProperty('System.AppUserModel.ID')
  if ($aumid -cne ($runtime[0].PackageFamilyName + '!Atd')) { throw 'The Start Menu shortcut carries the wrong activation identity.' }

  $ocr = Invoke-Checked (Join-Path $layout 'atd-sandbox-helper.exe') @('ocr-status') | ConvertFrom-Json
  if ($ocr.appUserModelId -cne ($runtime[0].PackageFamilyName + '!SandboxHelper') -or
      $ocr.packageFullName -cne $runtime[0].PackageFullName) {
    throw 'The installed OCR helper did not receive its manifest identity.'
  }
  Write-Host "Confirmed $Release as $($state.packageFullName), $($state.externalRoot), $aumid"
  return $wanted.fullName
}

function Test-Lifecycle {
  if (!$NextBase -or !$FallbackBase) { return }
  $signingVerifier = Join-Path $PSScriptRoot '../../packaging/release/verify-signer.ps1'
  & $signingVerifier -File $NextBase -Leaf $Leaf
  & $signingVerifier -File $FallbackBase -Leaf $Leaf
  $original = Invoke-Checked $exe @('--probe-system-integration') | ConvertFrom-Json
  $rival = Join-Path $work 'other-install'
  New-Item -ItemType Directory -Path $rival | Out-Null
  Copy-Item -LiteralPath $integrator -Destination $rival
  Copy-Item -LiteralPath $exe -Destination $rival
  Invoke-Checked (Join-Path $rival 'atd-install-integration.exe') @('--register-system-integration', $NextBase) 1 | Out-Null
  if ((Get-AppxPackage -Name $family).PackageFullName -cne $original.packageFullName) {
    throw 'Registration from a different external root changed the current owner.'
  }

  Invoke-Checked $integrator @('--register-system-integration', $NextBase) | Out-Null
  $next = Invoke-Checked $exe @('--probe-system-integration') | ConvertFrom-Json
  if (!$next.baseRegistered -or $next.modernExplorer -or $next.packageFullName -ceq $original.packageFullName -or
      $next.packageFullName -cne (Get-AppxPackage -Name $family).PackageFullName) {
    throw 'The new base did not replace the earlier installed package.'
  }
  $invalid = Join-Path $work 'Not.An.Appx.msix'
  Set-Content -LiteralPath $invalid -Value 'this is not an MSIX archive'
  Invoke-Checked $integrator @('--register-system-integration', $FallbackBase, $invalid) | Out-Null
  $after = Invoke-Checked $exe @('--probe-system-integration') | ConvertFrom-Json
  if (!$after.baseRegistered -or $after.modernExplorer -or $after.packageFullName -ceq $next.packageFullName -or
      $after.packageFullName -cne (Get-AppxPackage -Name $family).PackageFullName) {
    throw 'A broken modern package did not leave a confirmed supported base.'
  }
  Write-Host "Verified same-family replacement, denied foreign root, and verified base recovery after modern failure."
}

function Invoke-OwnedUninstall {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AtdFixtureArgv {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  public static extern IntPtr CommandLineToArgvW(string cmd, out int argc);
  [DllImport("kernel32.dll")]
  public static extern IntPtr LocalFree(IntPtr ptr);
}
'@
  $command = (Get-ItemProperty -LiteralPath $arp).QuietUninstallString
  $count = 0
  $native = [AtdFixtureArgv]::CommandLineToArgvW($command, [ref]$count)
  if ($native -eq [IntPtr]::Zero -or $count -lt 3) { throw 'Invalid owned quiet uninstall command.' }
  try {
    $arguments = @(0..($count - 1) | ForEach-Object {
      [Runtime.InteropServices.Marshal]::PtrToStringUni([Runtime.InteropServices.Marshal]::ReadIntPtr($native, $_ * [IntPtr]::Size))
    })
  } finally {
    [void][AtdFixtureArgv]::LocalFree($native)
  }
  $system = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if ($arguments[0] -ine $system) { throw 'The quiet uninstall command has a foreign host.' }
  Invoke-Checked $arguments[0] $arguments[1..($count - 1)] | Out-Null
}

function Install-PendingUpdate {
  $packages = Join-Path $place 'packages'
  $arch = (node -p 'process.arch').Trim()
  $stem = "Atd-$Version-win-$arch"
  $feedPath = Join-Path $UpgradeEvidenceDirectory "releases.win-$arch.json"
  $feed = Get-Content -Raw -LiteralPath $feedPath | ConvertFrom-Json
  $targets = @($feed.Assets | Where-Object { $_.PackageId -ceq 'Atd' -and $_.Type -ceq 'Full' -and $_.Version -ceq $Version })
  if ($targets.Count -ne 1 -or $targets[0].FileName -cne "$stem-full.nupkg") {
    throw 'The smoke feed does not identify exactly the planned Windows update.'
  }
  $asset = $targets[0]
  $assetFile = Join-Path $work 'candidate.json'
  $asset | ConvertTo-Json -Compress | Set-Content -LiteralPath $assetFile -Encoding utf8NoBOM
  $target = Join-Path $packages $asset.FileName
  $receipt = Join-Path $packages 'atd-pending.json'
  foreach ($name in @($asset.FileName, "$stem.cat", "$stem.trust.json", 'atd-pending.json')) {
    if (Test-Path -LiteralPath (Join-Path $packages $name)) { throw "Unexpected preexisting update file $name." }
  }
  if (!$R2Route -or [Environment]::UserInteractive) {
    foreach ($name in @("$stem.cat", "$stem.trust.json")) {
      Copy-Item -LiteralPath (Join-Path $UpgradeEvidenceDirectory $name) -Destination (Join-Path $packages $name)
    }
    Copy-Item -LiteralPath $UpgradePackage -Destination $target
    Invoke-Checked $exe @('--verify-update-package', $assetFile, $target, '--reconstructed') | Out-Null
    Copy-Item -LiteralPath $assetFile -Destination $receipt
    if ([Environment]::UserInteractive) {
      foreach ($decision in @('Cancel','Busy')) {
        & (Join-Path $PSScriptRoot '../maintenance-recovered.ps1') -Image $exe -TargetVersion $Version -Decision $decision
      }
      if ($R2Route) {
        # Start the measured network update with a freshly installed base and empty pending slot.
        Invoke-OwnedUninstall
        Invoke-Checked $PreviousSetup @('--silent') | Out-Null
        Confirm-Install $PreviousVersion $PreviousLeaf $PreviousCandidateLayout | Out-Null
        foreach ($name in @($asset.FileName, "$stem.cat", "$stem.trust.json", 'atd-pending.json')) {
          if (Test-Path -LiteralPath (Join-Path $packages $name)) { throw "Reinstalled base retained $name." }
        }
      }
    }
  }
  if ($R2Route) {
    $trust = Get-Content -Raw -LiteralPath (Join-Path $UpgradeEvidenceDirectory "$stem.trust.json") | ConvertFrom-Json
    if ($trust.rehearsalId -cne $RehearsalRun -or $trust.deltaBaseVersion -cne $PreviousVersion) {
      throw 'Target is outside the isolated rehearsal domain or bound to a different base.'
    }
    $basePackages = @(Get-ChildItem -LiteralPath $packages -File | Where-Object {
      $_.Name -cin "Atd-$PreviousVersion-win-$arch-full.nupkg","Atd-$PreviousVersion-full.nupkg"
    })
    if (!$basePackages.Count) { throw 'The installed base has no cached package for the delta rehearsal.' }
    if ($R2Route -ceq 'Full') {
      foreach ($base in $basePackages) { Move-Item -LiteralPath $base.FullName -Destination (Join-Path $work $base.Name) }
    }
  }
  if (![Environment]::UserInteractive) {
    Write-Host 'Native Prepared handoff skipped on this noninteractive desktop. The installed previous Atd.exe authenticated the staged package.'
    Write-Host 'On an isolated attended Windows account use installation-smoke.ps1 -RequireUpgrade with the two signed releases and their evidence.'
    return 'authenticated-only-no-interactive-desktop'
  }
  if (!$OperatorConfirmation) { . (Join-Path $PSScriptRoot 'approve-update-fixture.ps1') }

  $start = [Diagnostics.ProcessStartInfo]::new($exe)
  $start.UseShellExecute = $false
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $operation = if ($R2Route) { '--check-and-install-update' } else { '--install-pending-update' }
  $start.ArgumentList.Add($operation)
  $start.ArgumentList.Add('--no-restart')
  $shell = [Diagnostics.Process]::Start($start)
  $worker = $null
  $child = $null
  $approved = $false
  try {
    $stdout = $shell.StandardOutput.ReadToEndAsync()
    $stderr = $shell.StandardError.ReadToEndAsync()
    $prompt = "Restart Atd to install ${Version}? Atd will defer while tasks are running."
    if ($OperatorConfirmation) { Write-Host "Confirm the displayed prompt in the disposable session: $prompt" }
    $exePath = Join-Path $packages "atd-updater-$Version\Update.exe"
    $deadline = [DateTime]::UtcNow.AddSeconds($(if ($R2Route) { 1250 } else { 180 }))
    while ([DateTime]::UtcNow -lt $deadline) {
      if (!$child -and !$shell.HasExited) {
        $descendants = @(Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId = $($shell.Id) AND Name = 'Atd.exe'" |
          Where-Object { $_.ExecutablePath -ieq $exe -and $_.CommandLine -match '(?:^|\s)--pending-update-session(?:\s|$)' })
        if ($descendants.Count -gt 1) { throw 'The update command opened more than one matching shell.' }
        if ($descendants.Count -eq 1) {
          $child = Get-Process -Id $descendants[0].ProcessId -ErrorAction Stop
          $null = $child.Handle
        }
      }
      if ($child -and !$child.HasExited -and !$approved -and !$OperatorConfirmation) {
        $approved = [AtdFixtureConsent]::Approve([uint32]$child.Id, $prompt)
      }
      if (!$worker) {
        $worker = Get-Process -Name Update -ErrorAction SilentlyContinue |
          Where-Object Path -ieq $exePath | Select-Object -First 1
        if ($worker) { $null = $worker.Handle }
      }
      if ($shell.HasExited -and ($shell.ExitCode -ne 75 -or ($worker -and $worker.HasExited))) { break }
      Start-Sleep -Milliseconds 50
    }
    if (!$shell.HasExited) { throw 'The normal pending-update shell did not exit after the consented handoff.' }
    $started = $stdout.GetAwaiter().GetResult()
    $errors = $stderr.GetAwaiter().GetResult()
    if ($started) { Write-Host $started }
    if ($errors) { Write-Host $errors }
    Write-Host "Previous shell exit $($shell.ExitCode), PID $($shell.Id)."
    if ($shell.ExitCode -ne 75 -or !$child -or !$child.HasExited -or $child.ExitCode -ne 0 -or
        (!$approved -and !$OperatorConfirmation) -or !$worker -or
        !$worker.HasExited -or $worker.ExitCode -ne 0) {
      throw 'The normal update command, real consent or the signed Prepared child did not succeed.'
    }
    $response = $started | ConvertFrom-Json
    if ($response.handoff -ne $true -or $response.status -cne 'pending' -or
        $response.version -cne $Version -or $response.pid -ne $child.Id -or
        !$response.resultFile -or ![IO.Path]::IsPathFullyQualified($response.resultFile)) {
      throw 'The accepted handoff lacks its external completion record.'
    }
    & (Join-Path $PSScriptRoot 'wait-update-result.ps1') -File $response.resultFile -Version $Version | Out-Null
    if ($R2Route) {
      $expectedFile = "$stem-$($R2Route.ToLowerInvariant()).nupkg"
      if ($response.handoff -ne $true -or $response.pid -ne $child.Id -or
          $response.verified.version -cne $Version -or $response.verified.downloaded -cne $expectedFile -or
          $response.verified.canonicalized -ne ($R2Route -ceq 'Delta')) {
        throw 'The signed installed shell did not authenticate the requested download and reconstruction.'
      }
      $script:networkEvidence = $response.verified
    }
    Write-Host "Verified maintenance shell PID $($child.Id) exited $($child.ExitCode)."
    Write-Host "Verified the Prepared updater child PID $($worker.Id) exited $($worker.ExitCode)."
  } finally {
    if (!$shell.HasExited) { $shell.Kill() }
    if ($worker -and !$worker.HasExited) { $worker.Kill($true) }
    if ($worker) { $worker.Dispose() }
    if ($child) { $child.Dispose() }
    $shell.Dispose()
  }
  $observer = Join-Path $work 'atd-update-observer.exe'
  $targetIntegrator = Join-Path $CandidateLayout 'atd-install-integration.exe'
  Copy-Item -LiteralPath $targetIntegrator -Destination $observer
  $observerHash = (Get-FileHash -LiteralPath $observer -Algorithm SHA256).Hash
  if ($observerHash -cne (Get-FileHash -LiteralPath $targetIntegrator -Algorithm SHA256).Hash) {
    throw 'The outside-root update observer differs from the signed candidate.'
  }
  & (Join-Path $PSScriptRoot '../../packaging/release/verify-signer.ps1') -File $observer -Leaf $Leaf
  Invoke-Checked $observer @('--await-update-result', $Version) | Out-Null
  return 'prepared-applied'
}

try {
  & (Join-Path $PSScriptRoot 'setup-owner-fixture.ps1') -Setup $Setup -FullPackage $FullPackage
  $upgrade = if ($PreviousLookup -ceq 'disabled') { 'first-install-delta-disabled' } else { 'first-install-no-previous-release' }
  $priorPackageFullName = $null
  $sdkFixture = Join-Path $PSScriptRoot 'sdk-failure-fixture.ps1'
  $sdkCrashRecovery = 'not-run-requires-two-rebuilt-rehearsal-releases'
  $sdkInputs = @{ Setup = $Setup; FullPackage = $FullPackage; Leaf = $Leaf; CandidateLayout = $CandidateLayout }
  if ($PreviousSetup) {
    Invoke-Checked $PreviousSetup @('--silent') | Out-Null
    $priorPackageFullName = Confirm-Install $PreviousVersion $PreviousLeaf $PreviousCandidateLayout
    & $sdkFixture -Case Apply @sdkInputs
    if ((Confirm-Install $PreviousVersion $PreviousLeaf $PreviousCandidateLayout) -cne $priorPackageFullName) {
      throw 'SDK rollback changed the previous installation identity.'
    }
    if ($R2Route) {
      $crashInputs = @{
        PreviousSetup = $PreviousSetup; PreviousVersion = $PreviousVersion; TargetVersion = $Version
        UpgradePackage = $UpgradePackage; UpgradeEvidenceDirectory = $UpgradeEvidenceDirectory; RehearsalRun = $RehearsalRun
      }
      & $sdkFixture -Case CrashRecovery @sdkInputs @crashInputs
      if ((Confirm-Install $PreviousVersion $PreviousLeaf $PreviousCandidateLayout) -cne $priorPackageFullName) {
        throw 'Recovery from the interrupted SDK changed the confirmed previous installation identity.'
      }
      $sdkCrashRecovery = 'verified-two-rebuilt-rehearsal-releases'
    }
    Invoke-Checked (Join-Path $CandidateLayout 'atd-install-integration.exe') @('--check-install-owner') | Out-Null
    $upgrade = Install-PendingUpdate
    if ($upgrade -cne 'prepared-applied') {
      Invoke-OwnedUninstall
      Invoke-Checked $Setup @('--silent') | Out-Null
    }
  } else {
    Invoke-Checked $Setup @('--silent') | Out-Null
    Write-Host "Installed handoff did not run ($PreviousLookup). First install and removal still run."
  }
  $packageFullName = Confirm-Install $Version $Leaf $CandidateLayout
  if (!$PreviousSetup) {
    & $sdkFixture -Case Apply @sdkInputs
    if ((Confirm-Install $Version $Leaf $CandidateLayout) -cne $packageFullName) {
      throw 'SDK rollback changed the confirmed installation identity.'
    }
  }
  Test-Lifecycle
  New-Item -ItemType Directory -Path $manifestRoot -Force | Out-Null
  $createdHostFixtures = $true
  @{name=$hostName; type='stdio'; path=(Join-Path $layout 'atd-chrome-host.exe')} |
    ConvertTo-Json -Compress | Set-Content -LiteralPath $hostManifest -Encoding utf8NoBOM
  New-Item -Path $chromeKey -Force | Out-Null
  New-Item -Path $edgeKey -Force | Out-Null
  Set-Item -LiteralPath $chromeKey -Value $hostManifest
  $foreignManifest = Join-Path $work 'foreign-native-host.json'
  Set-Item -LiteralPath $edgeKey -Value $foreignManifest
  Invoke-OwnedUninstall
  $ownedHost = Get-Item -LiteralPath $chromeKey -ErrorAction SilentlyContinue
  if (($ownedHost -and $ownedHost.GetValue('')) -or (Get-Item -LiteralPath $edgeKey).GetValue('') -cne $foreignManifest) {
    throw 'Native host unregister removed another installation or retained the owned entry.'
  }
  if ((Get-AppxPackage -Name $family) -or (Test-Path -LiteralPath $arp) -or
      (Test-Path -LiteralPath $place) -or !(Test-Path -LiteralPath $sentinel)) {
    throw 'Uninstall left installation state or removed user data.'
  }
  Invoke-Checked $Setup @('--silent') | Out-Null
  Start-Sleep -Seconds 4
  $reinstalledPackage = Confirm-Install $Version $Leaf $CandidateLayout
  if ($reinstalledPackage -cne $packageFullName -or !(Test-Path -LiteralPath $sentinel)) {
    throw 'Immediate reinstall did not survive the earlier uninstall or preserve user data.'
  }
  & $sdkFixture -Case LostCurrent @sdkInputs
  if ((Confirm-Install $Version $Leaf $CandidateLayout) -cne $packageFullName) {
    throw 'Repair of a missing current changed the confirmed system identity.'
  }
  & (Join-Path $PSScriptRoot 'setup-owner-fixture.ps1') -Setup $Setup -FullPackage $FullPackage -PartialRegistration
  $repairedIdentity = Confirm-Install $Version $Leaf $CandidateLayout
  if ($packageFullName -cne $repairedIdentity) { throw 'Repair changed the confirmed system identity.' }
  if ([Environment]::UserInteractive) {
    & (Join-Path $PSScriptRoot '../../crates/ai-win-shell/src/updater/tests/maintenance-refusal.ps1') -Image $exe -DataDirectory $env:AI_AGENT_DATA_DIR
  }
  Invoke-OwnedUninstall
  if ((Get-AppxPackage -Name $family) -or (Test-Path -LiteralPath $arp) -or
      (Test-Path -LiteralPath $place) -or !(Test-Path -LiteralPath $sentinel)) {
    throw 'Removal after immediate reinstall failed.'
  }
  [ordered]@{
    schemaVersion = 1
    version = $Version
    arch = (node -p 'process.arch').Trim()
    packageFullName = $packageFullName
    upgrade = $upgrade
    verifiedDownload = $script:networkEvidence
    previousLookup = $PreviousLookup
    previousVersion = if ($PreviousVersion) { $PreviousVersion } else { $null }
    previousPackageFullName = $priorPackageFullName
    uninstallVerified = $true
    immediateReinstallVerified = $true
    sdkUnwritableRootVerified = $true
    sdkRollbackVerified = $true
    sdkCrashRecovery = $sdkCrashRecovery
    lostCurrentRepairVerified = $true
  } | ConvertTo-Json -Compress | Set-Content -LiteralPath $EvidenceReport -Encoding utf8NoBOM
} finally {
  if ($createdHostFixtures) {
    Remove-Item -LiteralPath $chromeKey, $edgeKey, $hostManifest -Force -ErrorAction SilentlyContinue
  }
  Remove-Item -LiteralPath $work -Recurse -Force
}
