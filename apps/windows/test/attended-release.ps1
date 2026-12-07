#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $EvidenceDirectory,
    [Parameter(Mandatory)] [string] $InstalledVersion
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::UserInteractive -or $env:ATD_WINDOWS_ISOLATED_TESTS -cne '1') {
    throw 'Use an attended, disposable Windows account with an installed test release, synthetic documents, and ATD_WINDOWS_ISOLATED_TESTS=1.'
}
$os = Get-CimInstance Win32_OperatingSystem
$build = [int] $os.BuildNumber
$arch = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
if ($os.ProductType -ne 1 -or $arch -notin 'X64','Arm64' -or $build -lt 19044 -or
    ($build -ge 22000 -and $build -lt 22621) -or
    [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture.ToString() -ne $arch) {
    throw 'Use native PowerShell on a supported Windows 10 or Windows 11 client.'
}
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$record = (New-Item -ItemType Directory -Path $EvidenceDirectory -ErrorAction Stop).FullName
$installed = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Atd/current'
$package = @(Get-AppxPackage -Name 'com.junerdd.ai')
if ($package.Count -ne 1) { throw 'Expected exactly one registered release package in the test account.' }
[xml] $metadata = Get-Content -LiteralPath (Join-Path $installed 'sq.version') -Raw
if ($metadata.package.metadata.version -cne $InstalledVersion) { throw 'Installed release version differs.' }
$report = [ordered]@{
    version = $InstalledVersion
    package = $package[0].PackageFullName
    os = $os.Caption
    build = $build
    arch = $arch
    runs = [ordered]@{}
    observations = [ordered]@{}
}
function Save-Report {
    $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $record 'results.json')
}
function Invoke-Fixture([string] $Name, [string] $Tool, [string[]] $Arguments) {
    $log = Join-Path $record ($Name + '.log')
    & $Tool @Arguments 2>&1 | Tee-Object -FilePath $log | Out-Host
    $code = $LASTEXITCODE
    $report.runs[$Name] = @{ exitCode = $code; log = [IO.Path]::GetFileName($log) }
    Save-Report
    if ($code -ne 0) { throw "$Name failed ($code). See $log." }
}
# Each device observation records its own evidence. An unavailable ordinary Edit is distinct from a
# successful approved write, including on a machine that passed all the layered-window assertions.
function Observe([string] $Name, [string] $Expectation, [string[]] $Allowed = @('PASS')) {
    Write-Host $Expectation
    $status = (Read-Host ("$Name [" + ($Allowed -join ', ') + ', FAIL, UNVERIFIED]')).Trim().ToUpperInvariant()
    $observed = (Read-Host 'Record the observed UI result, error code or fixture filename (synthetic data only)').Trim()
    $report.observations[$Name] = @{ status = $status; observed = $observed }
    Save-Report
    if ($status -notin $Allowed -or !$observed) { throw "$Name lacks a passing observation." }
}
Save-Report
Push-Location $repo
try {
    Invoke-Fixture 'signed-driver' 'node' @('apps/windows/crates/ai-win-driver/tests/run-signed-fixture.mjs')
    Invoke-Fixture 'selection-and-capture' 'pwsh' @('-NoProfile','-File','apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/windows.ps1')
    foreach ($mode in 'ordinary','layered','protected') {
        $snapshot = Join-Path $record ("edit-$mode.json")
        $script = Join-Path $PSScriptRoot 'selection-sample.ps1'
        $start = [Diagnostics.ProcessStartInfo]::new((Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'))
        $start.UseShellExecute = $false
        foreach ($arg in @('-NoProfile','-STA','-File',$script,'-Mode',$mode,'-Record',$snapshot)) {
            $start.ArgumentList.Add($arg)
        }
        $sample = [Diagnostics.Process]::Start($start)
        try {
            $limit = [DateTime]::UtcNow.AddSeconds(30)
            while (!(Test-Path -LiteralPath $snapshot) -and !$sample.HasExited -and [DateTime]::UtcNow -lt $limit) {
                Start-Sleep -Milliseconds 200
            }
            $state = Get-Content -LiteralPath $snapshot -Raw | ConvertFrom-Json
            if ($state.layered -ne ($mode -ne 'ordinary') -or $state.text -cne 'before sample after') {
                throw 'Unexpected initial native Edit style or text.'
            }
            $expected = 'before sample after'
            if ($mode -eq 'ordinary' -and !$state.query -and $state.error -ne 0) {
                Observe 'ordinary-edit-read' 'Return focus to the synthetic selected Edit. The real selection action must report protection status unavailable, leave the selection/clipboard intact and send no text.' @('UNAVAILABLE')
                $report.observations['ordinary-edit-write'] = @{ status = 'NOT COVERED'; observed = "GetWindowDisplayAffinity failed ($($state.error))." }
            } elseif ($state.query -and $state.affinity -eq 0 -and $mode -ne 'protected') {
                Observe "$mode-edit-write" 'Return focus to the selected word sample. Decline one replacement and verify the text is unchanged. Select that word again, approve replacing it with verified, and check the resulting document.'
                $expected = 'before verified after'
            } elseif ($mode -eq 'protected' -and $state.query -and $state.affinity -eq 0x11) {
                Observe 'protected-edit' 'Return focus to the synthetic protected window. Request its selection. Confirm a protection error, no returned text, and an unchanged clipboard and document.'
            } else { throw "Unexpected native affinity result for $mode. See $snapshot." }
            $after = Get-Content -LiteralPath $snapshot -Raw | ConvertFrom-Json
            if ($sample.HasExited -or $after.text -cne $expected) { throw "Incorrect native Edit result for $mode." }
        } finally {
            if (!$sample.HasExited) {
                [void]$sample.CloseMainWindow()
                if (!$sample.WaitForExit(3000)) { $sample.Kill($true); $sample.WaitForExit() }
            }
            $sample.Dispose()
        }
    }
    Observe 'capture-allow' 'Choose just the synthetic fixture window in the Windows picker. The image must show that window. On systems missing newer programmatic or border APIs the ordinary picker must still capture it.'
    Observe 'capture-cancel' 'Cancel the Windows picker. Verify that the operation ends with no saved or uploaded frame and the next explicit request opens the picker again.'
    Observe 'toast-cold' 'With the test shell stopped, activate its installed notification. Confirm the current release starts once, shows the intended task, and uses its registered AUMID, CLSID and executable path.'
    Observe 'explorer' 'Use Explorer on a synthetic file and folder. Confirm the single menu entry for this installation, its expected modern/classic placement and the intended local selection.'
    if ($build -ge 22621 -and $package[0].Dependencies.Name -match '^Microsoft\.WindowsAppRuntime') {
        Observe 'widgets-board' 'Add the opted-in Atd widget in Win+W, inspect its picker artwork, activate its desktop target, then remove it.'
    } else {
        $report.observations['widgets-board'] = @{ status = 'NOT COVERED'; observed = 'Current package or OS does not include the Win+W opt-in framework.' }
        Save-Report
    }
    Observe 'desktop-pins' 'Add a desktop pin in the app, quit, start this version again and activate the pin. Verify the matching desktop item opens.'
} finally {
    Pop-Location
    Save-Report
}
