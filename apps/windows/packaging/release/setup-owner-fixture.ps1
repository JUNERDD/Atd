param(
    [Parameter(Mandatory)][string] $Setup,
    [Parameter(Mandatory)][string] $FullPackage,
    [switch] $PartialRegistration
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'fixture-directory.ps1')
if (!$IsWindows -or $env:ATD_WINDOWS_ISOLATED_TESTS -cne '1') {
    throw 'The installer ownership fixture requires a disposable Windows test account.'
}
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Atd'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Atd'
function Check-Retry([int] $Expected) {
    $p = Start-Process -FilePath $Setup -ArgumentList '--check-install-owner' -PassThru -NoNewWindow
    try {
        if (!$p.WaitForExit(180000)) { $p.Kill($true); throw 'Installer preflight did not finish.' }
        Write-Host "Interrupted-installation preflight: native exit $($p.ExitCode)."
        if ($p.ExitCode -ne $Expected) { throw "Expected ownership preflight exit $Expected." }
    } finally { $p.Dispose() }
}
if ($PartialRegistration) {
    # The signed installer, its effective system registration, and its disposable ownership
    # were independently verified by Confirm-Install before inducing this SDK interruption.
    Check-Retry 0
    $owned = Get-Item -LiteralPath $key
    if (!(Test-InstalledDirectory $owned.GetValue('InstallLocation') $root) -or
        !$owned.GetValue('UninstallString') -or !$owned.GetValue('QuietUninstallString')) {
        throw 'The signed installation has no confirmed ARP owner.'
    }
    $names = @($owned.GetValueNames() | Where-Object { $_ -cnotin 'DisplayIcon','InstallLocation' })
    $retired = @{}
    foreach ($name in $names) {
        $retired[$name] = @{ value=$owned.GetValue($name, $null, 'DoNotExpandEnvironmentNames'); kind=$owned.GetValueKind($name) }
    }
    $outside = [byte[]](1, 7, 19, 255)
    $foreignName = 'AtdFixtureOtherOwner'
    foreach ($name in $names) { Remove-ItemProperty -LiteralPath $key -Name $name -ErrorAction Stop }
    try {
        Check-Retry 0
        New-ItemProperty -LiteralPath $key -Name $foreignName -Value $outside -PropertyType Binary | Out-Null
        Check-Retry 1
        $observed = (Get-Item -LiteralPath $key).GetValue($foreignName)
        if ([Convert]::ToHexString($observed) -cne [Convert]::ToHexString($outside)) {
            throw 'Partial registration verification changed unowned bytes.'
        }
        Remove-ItemProperty -LiteralPath $key -Name $foreignName
        $repair = Start-Process -FilePath $Setup -ArgumentList '--silent' -PassThru -NoNewWindow
        try {
            if (!$repair.WaitForExit(180000)) { $repair.Kill($true); throw 'Interrupted ARP repair timed out.' }
            if ($repair.ExitCode -ne 0) { throw "Interrupted ARP repair failed ($($repair.ExitCode))." }
        } finally { $repair.Dispose() }
        Check-Retry 0
        if (!(Get-Item -LiteralPath $key).GetValue('QuietUninstallString')) { throw 'Repair did not restore ARP.' }
    } finally {
        $current = Get-Item -LiteralPath $key -ErrorAction SilentlyContinue
        if ($current -and (Test-InstalledDirectory $current.GetValue('InstallLocation') $root)) {
            if ($current.GetValue($foreignName)) { Remove-ItemProperty -LiteralPath $key -Name $foreignName }
            foreach ($name in $names) {
                if ($null -eq $current.GetValue($name)) {
                    New-ItemProperty -LiteralPath $key -Name $name -Value $retired[$name].value -PropertyType $retired[$name].kind | Out-Null
                }
            }
        }
    }
    return
}
if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $key)) {
    throw 'The disposable account has existing install state.'
}
$marker = [guid]::NewGuid().ToString()
$foreign = Join-Path ([IO.Path]::GetTempPath()) "other-$marker"
$values = @{
    DisplayName = 'Unrelated fixture application'
    DisplayIcon = "$foreign\Other.exe"
    UninstallString = '"other.exe" --uninstall'
    QuietUninstallString = '"other.exe" --uninstall --silent'
    AtdOwnershipTest = $marker
}
New-Item -Path $key -ErrorAction Stop | Out-Null
try {
    foreach ($entry in $values.GetEnumerator()) {
        New-ItemProperty -LiteralPath $key -Name $entry.Key -Value $entry.Value -PropertyType String | Out-Null
    }
    foreach ($location in @($foreign, $root)) {
        New-ItemProperty -LiteralPath $key -Name InstallLocation -Value $location -PropertyType String -Force | Out-Null
        $start = [Diagnostics.ProcessStartInfo]::new($Setup)
        $start.UseShellExecute = $false
        $start.RedirectStandardError = $true
        $start.ArgumentList.Add('--silent')
        $process = [Diagnostics.Process]::Start($start)
        try {
            $errors = $process.StandardError.ReadToEndAsync()
            if (!$process.WaitForExit(90000)) {
                $process.Kill($true)
                throw 'Conflicting registration did not stop Setup.'
            }
            $text = $errors.GetAwaiter().GetResult()
            Write-Host "Conflicting InstallLocation: $location; Setup exit $($process.ExitCode); $text"
            if ($process.ExitCode -eq 0 -or $text -notlike '*Verify ownership of the existing Atd*') {
                throw 'Setup did not refuse at the pre-Velopack ownership check.'
            }
        } finally { $process.Dispose() }
        $actual = Get-Item -LiteralPath $key
        if ($actual.GetValue('InstallLocation') -cne $location -or (Test-Path -LiteralPath $root)) {
            throw 'Setup mutated install state before establishing ownership.'
        }
        foreach ($entry in $values.GetEnumerator()) {
            if ($actual.GetValue($entry.Key) -cne $entry.Value) { throw 'Setup changed a foreign ARP entry.' }
        }
    }
} finally {
    $actual = Get-Item -LiteralPath $key -ErrorAction SilentlyContinue
    if ($actual -and $actual.GetValue('AtdOwnershipTest') -ceq $marker) {
        Remove-Item -LiteralPath $key -ErrorAction Stop
    }
}


New-Item -ItemType Directory -Path $root -ErrorAction Stop | Out-Null
$update = Join-Path $root 'Update.exe'
$foreign = Join-Path $root ('unrelated-' + $marker)
try {
    Check-Retry 0
    $zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $FullPackage).Path)
    try {
        $entries = @($zip.Entries | Where-Object { $_.FullName -cmatch '^lib/[^/]+/Squirrel\.exe$' })
        if ($entries.Count -ne 1) { throw 'Expected one signed bundled updater.' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $update)
    } finally { $zip.Dispose() }
    $original = (Get-FileHash -LiteralPath $update).Hash
    Check-Retry 0
    [IO.File]::WriteAllText($foreign, $marker)
    Check-Retry 1
    if ([IO.File]::ReadAllText($foreign) -cne $marker -or (Get-FileHash -LiteralPath $update).Hash -cne $original) {
        throw 'Preflight changed files in the interrupted installation.'
    }
    Remove-Item -LiteralPath $foreign
    $handle = [IO.File]::OpenWrite($update)
    try { $handle.WriteByte(0) } finally { $handle.Dispose() }
    Check-Retry 1
} finally {
    Remove-Item -LiteralPath $update,$foreign -Force -ErrorAction SilentlyContinue
    [IO.Directory]::Delete($root, $false)
}
