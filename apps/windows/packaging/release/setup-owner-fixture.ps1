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
function Invoke-SetupOwner([string] $Argument, [int] $Expected, [string] $Case) {
    $start = [Diagnostics.ProcessStartInfo]::new($Setup)
    $start.UseShellExecute = $false
    $start.RedirectStandardError = $true
    $start.ArgumentList.Add($Argument)
    $process = [Diagnostics.Process]::Start($start)
    try {
        $errors = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(180000)) {
            $process.Kill($true)
            throw "$Case did not finish."
        }
        $stderr = $errors.GetAwaiter().GetResult()
        Write-Host "$Case ($Argument): native exit $($process.ExitCode). $stderr"
        if ($process.ExitCode -ne $Expected -or
            ($Expected -ne 0 -and $stderr -notlike '*Verify ownership of the existing Atd*')) {
            throw "$Case expected ownership preflight exit $Expected."
        }
    } finally { $process.Dispose() }
}
function Check-Retry([int] $Expected) {
    Invoke-SetupOwner '--check-install-owner' $Expected 'Interrupted-installation preflight'
}
if ($PartialRegistration) {
    # Confirm-Install has already checked the signed installation and the effective package
    # registration. Start with the actual SDK values, including their original registry types.
    Check-Retry 0
    $owned = Get-Item -LiteralPath $key
    $original = @{}
    try {
        if (!(Test-InstalledDirectory $owned.GetValue('InstallLocation') $root) -or
            !$owned.GetValue('UninstallString') -or !$owned.GetValue('QuietUninstallString') -or
            $owned.SubKeyCount -ne 0) {
            throw 'The signed installation has no confirmed ARP owner.'
        }
        foreach ($name in $owned.GetValueNames()) {
            $original[$name] = @{
                Value = $owned.GetValue($name, $null, 'DoNotExpandEnvironmentNames')
                Kind = $owned.GetValueKind($name)
            }
        }
    } finally { $owned.Dispose() }
    if ($original.Count -ne 12) { throw 'The signed install has unexpected ARP values.' }
    # Velopack 1.2.161 writes the string and DWORD values in this exact order.
    $throughLocation = @('DisplayIcon', 'DisplayName', 'DisplayVersion', 'InstallDate', 'InstallLocation')
    $stringValues = $throughLocation + @('Publisher', 'QuietUninstallString', 'UninstallString')
    $dwordValues = @('EstimatedSize', 'NoModify', 'NoRepair', 'Language')
    $sdkOrder = $stringValues + $dwordValues
    foreach ($name in $stringValues) {
        if ($original[$name].Kind -ne [Microsoft.Win32.RegistryValueKind]::String) {
            throw "Expected the SDK to write $name as REG_SZ."
        }
    }
    foreach ($name in $dwordValues) {
        if ($original[$name].Kind -ne [Microsoft.Win32.RegistryValueKind]::DWord) {
            throw "Expected the SDK to write $name as REG_DWORD."
        }
    }
    $updateProgram = [IO.Path]::Combine($original.InstallLocation.Value, 'Update.exe')
    $rawCommands = @{
        QuietUninstallString = ('"{0}" --uninstall --silent' -f $updateProgram)
        UninstallString = ('"{0}" --uninstall' -f $updateProgram)
    }
    foreach ($name in $rawCommands.Keys) {
        if ($original[$name].Value -ceq $rawCommands[$name] -or
            $original[$name].Value -notmatch '(?i)powershell\.exe.+-NoProfile.+-Command') {
            throw "Expected the already confirmed installation to have the final $name bootstrap."
        }
    }
    $scratch = [IO.Directory]::CreateTempSubdirectory('atd-partial-arp-').FullName
    $reg = Join-Path ([Environment]::SystemDirectory) 'reg.exe'
    $exportPath = 'HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Atd'
    $foreignName = 'AtdFixtureOtherOwner'
    $child = Join-Path $key ('AtdFixture-' + [guid]::NewGuid())
    $outside = [byte[]](1, 7, 19, 255)
    $asset = Join-Path $root 'current\Assets\Logo.png'
    $savedAsset = Join-Path $scratch 'Logo.png'

    function Set-PartialRegistration([string[]] $Names, [hashtable] $Overrides = @{}) {
        foreach ($name in $original.Keys) {
            if ($name -cin $Names) {
                $value = if ($Overrides.ContainsKey($name)) { $Overrides[$name] } else { $original[$name].Value }
                New-ItemProperty -LiteralPath $key -Name $name -Value $value -PropertyType $original[$name].Kind -Force | Out-Null
            } else {
                Remove-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue
            }
        }
        $partial = Get-Item -LiteralPath $key
        try {
            $actualNames = @($partial.GetValueNames())
            if ($actualNames.Count -ne $Names.Count -or
                @($actualNames | Where-Object { $_ -cnotin $Names }).Count -ne 0) {
                throw 'The fixture did not isolate the intended interrupted ARP values.'
            }
        } finally { $partial.Dispose() }
    }
    function Set-SdkRegistration(
        [ValidateRange(1,12)][int] $Count,
        [ValidateSet('UninstallString','QuietUninstallString')][string] $ConvertedCommand
    ) {
        $values = $rawCommands.Clone()
        if ($ConvertedCommand) { $values.Remove($ConvertedCommand) }
        Set-PartialRegistration @($sdkOrder[0..($Count - 1)]) $values
    }
    function Read-InstallTreeDigest {
        $summary = Get-ChildItem -LiteralPath $root -Recurse -Force -File | Sort-Object FullName | ForEach-Object {
            $relative = [IO.Path]::GetRelativePath($root, $_.FullName)
            $digest = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
            "$relative $digest"
        }
        [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData(
            [Text.Encoding]::UTF8.GetBytes($summary -join [char]0)
        ))
    }
    function Read-RegistrationDigest([string] $Destination) {
        $file = Join-Path $scratch $Destination
        & $reg export $exportPath $file /y | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not snapshot the test ARP key.' }
        (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    }
    function Reject-PartialRegistration([string] $Case, [string] $ExpectedTree, [switch] $CheckOnly) {
        $originalBytes = Read-RegistrationDigest 'before.reg'
        $argument = if ($CheckOnly) { '--check-install-owner' } else { '--silent' }
        Invoke-SetupOwner $argument 1 $Case
        if ((Read-RegistrationDigest 'after.reg') -cne $originalBytes) {
            throw "$Case changed the ARP key or a subkey."
        }
        if ($ExpectedTree -and (Read-InstallTreeDigest) -cne $ExpectedTree) {
            throw "$Case changed a file in the installed tree."
        }
    }
    function Check-UndisturbedRegistration([string] $Case, [string] $ExpectedTree) {
        $originalBytes = Read-RegistrationDigest 'before.reg'
        Invoke-SetupOwner '--check-install-owner' 0 $Case
        if ((Read-RegistrationDigest 'after.reg') -cne $originalBytes) {
            throw "$Case mutated the ARP key during check-only preflight."
        }
        if ($ExpectedTree -and (Read-InstallTreeDigest) -cne $ExpectedTree) {
            throw "$Case changed a file during check-only preflight."
        }
    }
    function Test-PreservedSdkProbe {
        $probe = Join-Path $root '.velopack_dir_test'
        if (Test-Path -LiteralPath $probe) { throw 'A Velopack directory probe already exists in the test install.' }
        $handle = [IO.File]::Open($probe, 'CreateNew', 'Write', 'None')
        try {
            try { $handle.Write($outside, 0, $outside.Length) } finally { $handle.Dispose() }
            $tree = Read-InstallTreeDigest
            foreach ($commands in @('raw SDK commands', 'final bootstrap commands')) {
                if ($commands -ceq 'raw SDK commands') { Set-SdkRegistration 12 }
                else { Set-PartialRegistration $sdkOrder }
                Check-UndisturbedRegistration "Complete ARP with $commands preserves the directory probe" $tree

                New-ItemProperty -LiteralPath $key -Name Publisher -Value 'Unrelated fixture publisher' -PropertyType String -Force | Out-Null
                Reject-PartialRegistration "Complete ARP with $commands and a foreign Publisher preserves the probe" $tree -CheckOnly
                New-ItemProperty -LiteralPath $key -Name Publisher -Value $original.Publisher.Value -PropertyType String -Force | Out-Null

                New-Item -Path $child | Out-Null
                try {
                    New-ItemProperty -LiteralPath $child -Name Fixture -Value $outside -PropertyType Binary | Out-Null
                    Reject-PartialRegistration "Complete ARP with $commands and a foreign subkey preserves the probe" $tree -CheckOnly
                } finally { Remove-Item -LiteralPath $child -Recurse }
            }
            if ([Convert]::ToHexString([IO.File]::ReadAllBytes($probe)) -cne [Convert]::ToHexString($outside)) {
                throw 'Signed Setup changed the original Velopack directory probe bytes.'
            }
        } finally { [IO.File]::Delete($probe) }
    }
    function Confirm-CompleteRegistration {
        Check-UndisturbedRegistration 'Complete ARP registration with the final bootstrap commands'
        $current = Get-Item -LiteralPath $key
        try {
            if (!(Test-InstalledDirectory $current.GetValue('InstallLocation') $root) -or
                $current.SubKeyCount -ne 0 -or $current.ValueCount -ne $sdkOrder.Count) {
                throw 'Signed Setup did not restore the complete ARP registration.'
            }
            foreach ($name in $sdkOrder) {
                if ($current.GetValueKind($name) -ne $original[$name].Kind) {
                    throw "Signed Setup restored the wrong registry type for $name."
                }
            }
            foreach ($name in $rawCommands.Keys) {
                if ($current.GetValue($name) -cne $original[$name].Value) {
                    throw "Signed Setup did not restore the final $name bootstrap."
                }
            }
        } finally { $current.Dispose() }
    }
    $repaired = $false
    try {
        Set-PartialRegistration @()
        Reject-PartialRegistration 'Empty ARP key'
        New-ItemProperty -LiteralPath $key -Name $foreignName -Value $outside -PropertyType Binary | Out-Null
        Reject-PartialRegistration 'Key contains only an unrecognized binary value'
        Remove-ItemProperty -LiteralPath $key -Name $foreignName
        Set-PartialRegistration @('InstallLocation')
        Reject-PartialRegistration 'InstallLocation without the first SDK value'

        Set-PartialRegistration @('DisplayIcon')
        New-ItemProperty -LiteralPath $key -Name DisplayIcon -Value (Join-Path $root 'current\Atd.exe') -PropertyType String -Force | Out-Null
        Reject-PartialRegistration 'DisplayIcon points to a different signed program'
        New-ItemProperty -LiteralPath $key -Name DisplayIcon -Value $original.DisplayIcon.Value -PropertyType ExpandString -Force | Out-Null
        Reject-PartialRegistration 'DisplayIcon has the wrong registry type'
        Set-PartialRegistration @('DisplayIcon', 'InstallLocation')
        New-ItemProperty -LiteralPath $key -Name InstallLocation -Value $scratch -PropertyType String -Force | Out-Null
        Reject-PartialRegistration 'InstallLocation points outside the verified install'
        Set-PartialRegistration @('DisplayIcon', 'Publisher')
        New-ItemProperty -LiteralPath $key -Name Publisher -Value 'Unrelated fixture publisher' -PropertyType String -Force | Out-Null
        Reject-PartialRegistration 'Publisher differs from the signed package'
        Set-PartialRegistration @('DisplayIcon', 'NoModify')
        New-ItemProperty -LiteralPath $key -Name NoModify -Value 2 -PropertyType DWord -Force | Out-Null
        Reject-PartialRegistration 'NoModify differs from the SDK DWORD'
        Set-PartialRegistration @('DisplayIcon')
        New-ItemProperty -LiteralPath $key -Name $foreignName -Value $outside -PropertyType Binary | Out-Null
        Reject-PartialRegistration 'Unrecognized binary value after DisplayIcon'
        Remove-ItemProperty -LiteralPath $key -Name $foreignName

        New-Item -Path $child | Out-Null
        New-ItemProperty -LiteralPath $child -Name Fixture -Value $outside -PropertyType Binary | Out-Null
        Reject-PartialRegistration 'Unexpected ARP subkey after DisplayIcon'
        Remove-Item -LiteralPath $child -Recurse

        Move-Item -LiteralPath $asset -Destination $savedAsset
        try { Reject-PartialRegistration 'Matching icon with an incomplete signed install' }
        finally { Move-Item -LiteralPath $savedAsset -Destination $asset }

        Set-PartialRegistration @('DisplayIcon', 'InstallLocation')
        Invoke-SetupOwner '--check-install-owner' 0 'Matching icon and location'

        Set-PartialRegistration @('DisplayIcon')
        Invoke-SetupOwner '--silent' 0 'Repair from the first SDK write'
        Confirm-CompleteRegistration

        $lateTree = Read-InstallTreeDigest
        Set-SdkRegistration 8
        New-ItemProperty -LiteralPath $key -Name Publisher -Value 'Unrelated fixture publisher' -PropertyType String -Force | Out-Null
        Reject-PartialRegistration 'Both SDK commands are present but Publisher is foreign' $lateTree
        Set-SdkRegistration 8
        New-ItemProperty -LiteralPath $key -Name $foreignName -Value $outside -PropertyType Binary | Out-Null
        Reject-PartialRegistration 'Both SDK commands are present with an unrecognized binary value' $lateTree
        Remove-ItemProperty -LiteralPath $key -Name $foreignName

        New-Item -Path $child | Out-Null
        New-ItemProperty -LiteralPath $child -Name Fixture -Value $outside -PropertyType Binary | Out-Null
        Reject-PartialRegistration 'Both SDK commands are present with an unexpected subkey' $lateTree
        Remove-Item -LiteralPath $child -Recurse
        Set-SdkRegistration 8
        New-ItemProperty -LiteralPath $key -Name Publisher -Value $original.Publisher.Value -PropertyType ExpandString -Force | Out-Null
        Reject-PartialRegistration 'Both SDK commands are present but Publisher has the wrong registry type' $lateTree
        Set-SdkRegistration 8
        New-ItemProperty -LiteralPath $key -Name UninstallString -Value $rawCommands.QuietUninstallString -PropertyType String -Force | Out-Null
        Reject-PartialRegistration 'Both command fields exist but the normal SDK command uses quiet flags' $lateTree
        Set-SdkRegistration 9
        New-ItemProperty -LiteralPath $key -Name EstimatedSize -Value ([string]$original.EstimatedSize.Value) -PropertyType String -Force | Out-Null
        Reject-PartialRegistration 'Both SDK commands are present but EstimatedSize is not a DWORD' $lateTree

        foreach ($count in 1..12) {
            Set-SdkRegistration $count
            Check-UndisturbedRegistration "Actual SDK prefix after write $count"
        }
        # The product converts UninstallString before QuietUninstallString, so only the
        # first mixed state can result from an interrupted conversion.
        Set-SdkRegistration 12 -ConvertedCommand UninstallString
        Check-UndisturbedRegistration 'Complete SDK key after only UninstallString was converted' $lateTree
        Set-SdkRegistration 12 -ConvertedCommand QuietUninstallString
        Reject-PartialRegistration 'UninstallString is raw but QuietUninstallString was already converted' $lateTree -CheckOnly

        Test-PreservedSdkProbe
        Set-SdkRegistration 8
        Invoke-SetupOwner '--silent' 0 'Repair from the eighth SDK write before EstimatedSize'
        Confirm-CompleteRegistration
        Invoke-SetupOwner '--silent' 0 'Reinstall over a complete registration with both bootstrap commands'
        Confirm-CompleteRegistration
        $repaired = $true
    } finally {
        try {
            if (!$repaired -and (Test-Path -LiteralPath $key)) {
                Remove-ItemProperty -LiteralPath $key -Name $foreignName -ErrorAction SilentlyContinue
                Remove-Item -LiteralPath $child -Recurse -ErrorAction SilentlyContinue
                Set-PartialRegistration @($original.Keys)
            }
        } finally {
            if (!(Test-Path -LiteralPath $savedAsset)) { Remove-Item -LiteralPath $scratch -Recurse }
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
