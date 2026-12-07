#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Interactive)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Run this script on native Windows.' }
$os = Get-CimInstance -ClassName Win32_OperatingSystem
$build = [int]$os.BuildNumber
if ($build -lt 19044 -or ($build -ge 22000 -and $build -lt 22621)) {
    throw "Unsupported Windows build $build. Use Windows 10 21H2+ or Windows 11 22H2+."
}
$architecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
$target = switch ($architecture) {
    X64 { 'x86_64-pc-windows-msvc' }
    Arm64 { 'aarch64-pc-windows-msvc' }
    default { throw "Unsupported Windows architecture $architecture." }
}
if ([System.Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne $architecture) {
    throw 'Use native PowerShell for the CPU architecture under test.'
}

Write-Host "Windows $($os.Version) build $build, target $target"
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../../../../../../..')).Path
$tests = @(
    'configured_capture_names_sort_by_utc_time',
    'delayed_paint_releases_delivery_and_enables_actions_on_that_card',
    'failed_timed_out_and_cancelled_cards_dismiss_only_the_original_surface',
    'oversized_recording_copy_can_cancel_and_retry_without_leaking_partial_file',
    'reparse_folder_cannot_receive_recovery_bytes',
    'staged_capture_denies_reads_until_saved',
    'existing_file_and_a_racing_target_keep_their_original_bytes',
    'native_recovery_offer_accepts_only_explicit_actions',
    'native_recovery_dialogs_close_on_revoke'
)
Push-Location $repo
try {
    node --test (Join-Path $PSScriptRoot 'native-delivery.mjs')
    if ($LASTEXITCODE -ne 0) { throw "Local service fixtures failed (exit $LASTEXITCODE)." }
    foreach ($test in $tests) {
        $flags = @('--nocapture')
        if ($test.StartsWith('native_')) { $flags += '--ignored' }
        $output = & cargo test --locked --offline -p ai-win-shell --target $target $test -- @flags
        $code = $LASTEXITCODE
        $output | Write-Host
        if ($code -ne 0 -or ($output -join "`n") -notmatch 'test result: ok\. 1 passed; 0 failed') {
            throw "Native fixture $test failed or did not run exactly once (exit $code)."
        }
    }
} finally {
    Pop-Location
}

if (-not $Interactive) {
    Write-Host 'Automated native and service fixtures completed. Full renderer/recording scenarios remain unverified.'
    return
}

Write-Host 'Use a disposable work profile and app instance with synthetic capture content. This runner never starts the app.'
$cases = [ordered]@{
    Recovery = 'Record or generate a synthetic capture larger than 64 MiB. Stop normally. Verify recovery offers Save as and Discard and leaves the current draft untouched in card mode. Cancel the native chooser and verify that the explicit recovery card returns with no new Save dialog. Choose an existing filename. The app must explain the conflict and preserve the original file bytes. Select a fresh local path, save, and open the resulting PNG or MP4.'
    Cancel = 'For a slow synthetic local copy, click Cancel after copying starts and before completion. No final file or staging file may remain when the worker exits. The source must be offered for a new save or discard. Repeat while reloading the original Panel document, switching its authenticated test service, and locking Windows. Verify the old dialog closes, the final file is absent, and no old attachment, result card, or success reply appears in the replaced document.'
    Card = 'With long screenshot result preference Card, finish a synthetic long capture. Verify the lightbox opens and no attachment appears in the composer. From the lightbox, Save and then retry after a same-name failure; Cancel must preserve the card and repeat Save must prompt for a new path. Ask must be available only via the confirmed current result and retain its own lifecycle.'
}
$unverified = 0
foreach ($case in $cases.GetEnumerator()) {
    Write-Host $case.Key
    Write-Host $case.Value
    $answer = (Read-Host 'Enter PASS, FAIL, or UNVERIFIED').Trim().ToUpperInvariant()
    if ($answer -ne 'PASS') {
        Write-Host "$($case.Key) $answer"
        $unverified++
    }
}
if ($unverified -ne 0) { throw "$unverified delivery assertions failed or remain unverified." }
