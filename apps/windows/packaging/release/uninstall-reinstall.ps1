param(
  [Parameter(Mandatory)][string] $Setup,
  [Parameter(Mandatory)][string] $Version,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string] $Leaf
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'fixture-directory.ps1')
if ($env:OS -cne 'Windows_NT' -or $env:ATD_WINDOWS_ISOLATED_TESTS -cne '1') {
  throw 'Use a disposable Windows account for the signed uninstall and reinstall fixture.'
}
$setupPath = (Resolve-Path -LiteralPath $Setup).Path
$local = [Environment]::GetFolderPath('LocalApplicationData')
$root = Join-Path $local 'Atd'
$current = Join-Path $root 'current'
$image = Join-Path $current 'Atd.exe'
$integrator = Join-Path $current 'atd-install-integration.exe'
$arp = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Atd'
$family = 'com.junerdd.ai'
$system = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$id = [Guid]::NewGuid().ToString('n')
$work = Join-Path ([IO.Path]::GetTempPath()) "atd-uninstall-fixture-$id"
$foreign = Join-Path $local "Atd-unrelated-fixture-$id"
$oldData = $env:AI_AGENT_DATA_DIR
$oldHome = $env:AI_ATD_HOME
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$transition = "Global\Atd.InstallTransition.Release.$sid"
$shellMutex = 'Local\com.junerdd.ai.instance'
if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $arp) -or
    (Get-AppxPackage -Name $family) -or (Get-Process -Name Atd -ErrorAction SilentlyContinue)) {
  throw 'The test account already has Atd state.'
}

function Start-FixtureProcess([string] $File, [string[]] $Arguments, [string] $RawArguments) {
  $start = [Diagnostics.ProcessStartInfo]::new($File)
  $start.UseShellExecute = $false
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  if ($RawArguments) {
    $start.Arguments = $RawArguments
  } else {
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
  }
  $process = [Diagnostics.Process]::Start($start)
  return @{
    Process = $process
    Output = $process.StandardOutput.ReadToEndAsync()
    Error = $process.StandardError.ReadToEndAsync()
  }
}

function Finish-FixtureProcess($Child, [int] $ExpectedExit, [string] $Label) {
  try {
    if (!$Child.Process.WaitForExit(125000)) {
      $Child.Process.Kill($true)
      throw "$Label did not exit within the fixture budget."
    }
    $output = $Child.Output.GetAwaiter().GetResult()
    $errors = $Child.Error.GetAwaiter().GetResult()
    $exit = $Child.Process.ExitCode
    Write-Host "$Label exit $exit."
    if ($errors) { Write-Host $errors.Trim() }
    if ($exit -ne $ExpectedExit) { throw "$Label expected exit $ExpectedExit but returned $exit." }
    return @{ Output = $output; Error = $errors }
  } finally {
    $Child.Process.Dispose()
  }
}

function Start-OwnedUninstall {
  $command = (Get-ItemProperty -LiteralPath $arp).QuietUninstallString
  $prefix = '"' + $system + '" '
  if (!$command.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The owned quiet uninstall command has an unexpected host.'
  }
  return Start-FixtureProcess -File $system -RawArguments ($command.Substring($prefix.Length))
}

function Enter-FixtureMutex([string] $Name) {
  $created = $false
  $mutex = [Threading.Mutex]::new($false, $Name, [ref]$created)
  if (!$created) {
    $mutex.Dispose()
    throw "The test account already has mutex $Name."
  }
  return $mutex
}

function Assert-Released {
  if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $arp) -or
      (Get-AppxPackage -Name $family)) {
    throw 'The uninstall returned before the entire verified install root and identity were removed.'
  }
}

function Assert-Installed {
  $signature = Get-AuthenticodeSignature -LiteralPath $integrator
  if ($signature.Status -ne 'Valid') { throw 'The installed integration executable is unsigned.' }
  $signer = [Convert]::ToHexString(
    [Security.Cryptography.SHA256]::HashData($signature.SignerCertificate.RawData)
  ).ToLowerInvariant()
  if ($signer -cne $Leaf) { throw 'The installed integration executable has the wrong signing leaf.' }
  $row = Get-ItemProperty -LiteralPath $arp
  if (![IO.Directory]::Exists($row.InstallLocation) -or $row.DisplayVersion -ine ($Version -replace '-rc\.\d+$')) {
    throw 'Apps & Features lost the reinstalled package identity.'
  }
  $probeChild = Start-FixtureProcess -File $image -Arguments @('--probe-system-integration')
  $probe = (Finish-FixtureProcess $probeChild 0 'Installed system integration').Output | ConvertFrom-Json
  $actual = Get-AppxPackage -Name $family
  if (!$probe.baseRegistered -or $probe.packageFullName -cne $actual.PackageFullName -or
      !(Test-InstalledDirectory $probe.externalRoot $current)) {
    throw 'Windows did not register the exact reinstalled Atd identity and location.'
  }
  return (Get-FileHash -LiteralPath $integrator -Algorithm SHA256).Hash
}

function Test-ForeignUninstallKey {
  $known = Join-Path $work 'known-retry-files'
  New-Item -ItemType Directory -Path $known | Out-Null
  $files = @('Update.exe', 'current/Atd.exe', 'current/atd-install-integration.exe',
    'current/atd-chrome-host.exe', 'current/sq.version')
  foreach ($file in $files) {
    Copy-Item -LiteralPath (Join-Path $root $file) -Destination (Join-Path $known (Split-Path -Leaf $file))
  }
  $item = Get-Item -LiteralPath $arp
  try {
    $originalValues = @($item.GetValueNames() | ForEach-Object {
      @{ Name = $_; Value = $item.GetValue($_); Kind = $item.GetValueKind($_).ToString() }
    })
  } finally {
    $item.Dispose()
  }

  $marker = Join-Path $root 'uninstall-foreign-fixture-lock.txt'
  Set-Content -LiteralPath $marker -Value 'hold the original root'
  $guard = [IO.File]::Open($marker, 'Open', 'Read', 'Read')
  $child = $null
  try {
    $child = Start-OwnedUninstall
    $deadline = [DateTime]::UtcNow.AddSeconds(105)
    while ((Test-Path -LiteralPath $arp) -and !$child.Process.HasExited -and [DateTime]::UtcNow -lt $deadline) {
      Start-Sleep -Milliseconds 20
    }
    if ((Test-Path -LiteralPath $arp) -or $child.Process.HasExited) {
      throw 'Did not observe Velopack remove the old ARP entry before the delayed cleanup ended.'
    }
    New-Item -Path $arp | Out-Null
    $foreignBytes = [byte[]]@(85, 0, 170, 5, 128)
    New-ItemProperty -LiteralPath $arp -Name 'ForeignFixtureValue' -PropertyType Binary -Value $foreignBytes | Out-Null
    $finished = $child
    $child = $null
    $reason = Finish-FixtureProcess $finished 1 'Uninstall with a foreign replacement ARP key'
    if ($reason.Error -notmatch 'A different uninstall registration replaced Atd' -or
        !(Test-Path -LiteralPath $marker)) {
      throw 'The worker did not refuse the replacement uninstall key.'
    }
    $item = Get-Item -LiteralPath $arp
    try {
      $names = @($item.GetValueNames())
      if ($names.Count -ne 1 -or $names[0] -cne 'ForeignFixtureValue' -or
          $item.GetValueKind('ForeignFixtureValue') -ne [Microsoft.Win32.RegistryValueKind]::Binary -or
          [Convert]::ToHexString($item.GetValue('ForeignFixtureValue')) -cne [Convert]::ToHexString($foreignBytes)) {
        throw 'The worker changed foreign registry values while handling partial uninstall.'
      }
    } finally {
      $item.Dispose()
    }
    # Recreate only this fixture's captured ownership so the ordinary uninstall can clean up.
    Remove-Item -LiteralPath $arp
    New-Item -Path $arp | Out-Null
    foreach ($entry in $originalValues) {
      New-ItemProperty -LiteralPath $arp -Name $entry.Name -PropertyType $entry.Kind -Value $entry.Value | Out-Null
    }
    if (!(Test-Path -LiteralPath $current)) {
      New-Item -ItemType Directory -Path $current | Out-Null
    }
    foreach ($file in $files) {
      $destination = Join-Path $root $file
      if (!(Test-Path -LiteralPath $destination)) {
        Copy-Item -LiteralPath (Join-Path $known (Split-Path -Leaf $file)) -Destination $destination
      }
    }
  } finally {
    $guard.Dispose()
    if ($child) {
      if (!$child.Process.HasExited) { [void]$child.Process.WaitForExit(125000) }
      $child.Process.Dispose()
    }
  }
}

$uninstall = $null
$fileLock = $null
$gate = $null
$localShell = $null
New-Item -ItemType Directory -Path $work, $foreign | Out-Null
try {
  $env:AI_AGENT_DATA_DIR = Join-Path $work 'service'
  $env:AI_ATD_HOME = Join-Path $work 'home'
  New-Item -ItemType Directory -Path $env:AI_AGENT_DATA_DIR | Out-Null
  $data = Join-Path $env:AI_AGENT_DATA_DIR 'keep'
  $outside = Join-Path $foreign 'keep'
  Set-Content -LiteralPath $data, $outside -Value 'fixture data'
  Finish-FixtureProcess (Start-FixtureProcess -File $setupPath -Arguments @('--silent')) 0 'First signed Setup' | Out-Null
  $original = Assert-Installed

  $gate = Enter-FixtureMutex $transition
  $before = Finish-FixtureProcess (Start-OwnedUninstall) 1 'Uninstall while Setup holds the gate'
  if ($before.Error -notmatch 'installation change is already in progress') {
    throw 'The uninstaller was not refused by the common installation lock.'
  }
  $gate.Dispose()
  $gate = $null
  if ((Assert-Installed) -cne $original) { throw 'The refused uninstall changed the installation.' }

  # Keep the real worker at its shell-exit wait after it takes the transition gate.
  $localShell = Enter-FixtureMutex $shellMutex
  $locked = Join-Path $root 'uninstall-fixture-lock.txt'
  Set-Content -LiteralPath $locked -Value 'a temporary sharing violation'
  $fileLock = [IO.File]::Open($locked, 'Open', 'Read', 'Read')
  $uninstall = Start-OwnedUninstall
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  $observed = $false
  while (!$uninstall.Process.HasExited -and [DateTime]::UtcNow -lt $deadline) {
    $probe = $null
    if ([Threading.Mutex]::TryOpenExisting($transition, [ref]$probe)) {
      $probe.Dispose()
      $observed = $true
      break
    }
    Start-Sleep -Milliseconds 40
  }
  if (!$observed) { throw 'The real uninstall worker never acquired the transition gate.' }
  $setupBusy = Finish-FixtureProcess (Start-FixtureProcess -File $setupPath -Arguments @('--silent')) 1618 'Setup while uninstall holds the gate'
  if ($setupBusy.Error -notmatch 'Acquire the per-user Atd installer transaction') {
    throw 'Setup failed for a reason other than the common installation lock.'
  }
  $localShell.Dispose()
  $localShell = $null
  $finished = $uninstall
  $uninstall = $null
  $failure = Finish-FixtureProcess $finished 1 'Uninstall with a locked installed fixture'
  if ($failure.Error -notmatch 'Velopack left files in the Atd installation' -or
      $failure.Error -match 'could not be restored' -or
      (Get-FileHash -LiteralPath $integrator -Algorithm SHA256).Hash -cne $original -or
      !(Test-Path -LiteralPath $arp) -or !(Test-Path -LiteralPath $locked)) {
    throw 'The partial uninstall did not leave the verified original retry entrance.'
  }
  $fileLock.Dispose()
  $fileLock = $null
  Finish-FixtureProcess (Start-OwnedUninstall) 0 'Retry SDK uninstall after releasing the file' | Out-Null
  Assert-Released

  # No timer between the uninstall result and Setup. Also observe the later SDK delete window.
  Finish-FixtureProcess (Start-FixtureProcess -File $setupPath -Arguments @('--silent')) 0 'Immediate signed reinstall' | Out-Null
  if ((Assert-Installed) -cne $original) { throw 'The immediate reinstall changed the expected payload.' }
  Start-Sleep -Seconds 4
  if ((Assert-Installed) -cne $original) { throw 'A delayed uninstall removed the replacement.' }
  foreach ($sentinel in @($data, $outside)) {
    if ((Get-Content -Raw -LiteralPath $sentinel).Trim() -cne 'fixture data') {
      throw 'Uninstall modified user data or an unrelated directory.'
    }
  }
  Test-ForeignUninstallKey
  Finish-FixtureProcess (Start-OwnedUninstall) 0 'Final uninstall' | Out-Null
  Assert-Released
  Write-Host 'Verified both real installer gate orders, partial-uninstall retry, immediate reinstall, preserved data and the foreign ARP bytes.'
} finally {
  if ($localShell) { $localShell.Dispose() }
  if ($gate) { $gate.Dispose() }
  if ($fileLock) { $fileLock.Dispose() }
  if ($uninstall) {
    if (!$uninstall.Process.HasExited) { [void]$uninstall.Process.WaitForExit(125000) }
    $uninstall.Process.Dispose()
  }
  $env:AI_AGENT_DATA_DIR = $oldData
  $env:AI_ATD_HOME = $oldHome
  Remove-Item -LiteralPath $work, $foreign -Recurse -Force
}
