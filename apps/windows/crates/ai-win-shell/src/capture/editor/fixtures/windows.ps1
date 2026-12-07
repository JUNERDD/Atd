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
Push-Location $repo
try {
    & cargo test --locked --offline -p ai-win-shell --target $target
    if ($LASTEXITCODE -ne 0) { throw "Unit tests failed (exit $LASTEXITCODE)." }

    $fixtures = @(
        'revoking_a_live_yes_no_prompt_closes_it_without_user_input',
        'delayed_stop_is_not_finished_until_the_terminal_answer_arrives',
        'an_unrelated_answer_never_replaces_the_current_result',
        'native_window_display_protection_matrix',
        'native_edit_fixture_does_not_admit_a_password_parent',
        'the_native_countdown_paints_without_activation_and_routes_cancel',
        'the_native_layered_window_applies_alpha_and_updates_its_caption',
        'blocked_get_data_retires_and_a_new_document_delivers_its_own_image',
        'actual_system_tiff_codec_decodes_bounded_synthetic_pixel',
        'native_shortcut_registration_suspends_resumes_and_ignores_unobserved_messages',
        'native_editor_confirms_supplied_pixels_and_tears_down_on_close',
        'native_editor_command_cannot_bypass_known_sensitive_data_by_switching_tools',
        'native_edit_fixture_observes_only_actual_edit_progress',
        'native_edit_fixture_applies_multiline_normalized_utf16_blocks',
        'native_edit_fixture_press_binds_child_selection_and_checked_style',
        'native_edit_fixture_refuses_whole_single_line_without_mutating_selection',
        'native_edit_fixture_delayed_dispatch_uses_only_its_frozen_payload',
        'native_ordinary_ocr_blocks_done_pin_enter_and_command_until_resolved',
        'native_long_capture_preserves_review_through_the_stitched_editor',
        'native_sensitive_preview_pending_blocks_done_pin_and_command_until_cancelled',
        'native_image_only_editor_keeps_local_selection_without_dispatching_remote_actions',
        'native_sink_writes_mp4_with_video_and_audio',
        'native_sink_preserves_the_long_pcm_gap_in_mp4_timestamps',
        'recording_stop_shortcut_is_one_shot_and_document_bound',
        'real_registration_does_not_shadow_core_or_require_hardware_or_service',
        'stitches_both_directions_and_keeps_header_and_footer_once',
        'control_highlight_and_click_choose_the_same_smallest_half_open_rect',
        'post_frame_evidence_must_match_the_complete_first_sample',
        'pending_import_expires_when_original_document_reloads',
        'native_stream_cannot_seek_outside_its_range_or_survive_revocation',
        'refuses_synchronous_providers_and_validates_worker_side_contents'
    )
    foreach ($fixture in $fixtures) {
        $flags = @('--include-ignored', '--nocapture')
        $output = & cargo test --locked --offline -p ai-win-shell --target $target $fixture -- @flags
        $code = $LASTEXITCODE
        $output | Write-Host
        if ($code -ne 0 -or ($output -join "`n") -notmatch 'test result: ok\. 1 passed; 0 failed') {
            throw "Native fixture $fixture failed or did not run exactly once (exit $code)."
        }
    }
} finally {
    Pop-Location
}

if (-not $Interactive) {
    Write-Host 'Automated fixtures completed. Manual device, permission, and UI assertions remain unverified.'
    return
}

Write-Host 'Use a disposable VM or a dedicated test user with a test build and synthetic files.'
Write-Host 'Keep the test app visible when recording. This runner never starts or installs it.'
$cases = [ordered]@{
    ShortcutRelease = 'In Notepad and Edge, hold a registered Ctrl chord. It must stay in place until every observed key has been up for at least 32 ms. Repress a shortcut key during settle. No action precedes the next 32 ms settle. Switch foreground while held. The action must cancel and all keys must work normally after release. Test Ctrl and Alt independently and overlap both sides of Ctrl to verify no double tap. Suspend shortcuts in the settings recorder and confirm a queued old action never runs after it resumes.'
    ActivationRetry = 'Choose the sample window and system audio explicitly. If the audio driver presents a pending activation, discard while pending and immediately open another recording. The previous job must close, the new job must be able to start, and no late audio or file may appear in the old job. Leave this assertion unverified if genuine delayed activation cannot be arranged. The automated delayed-response fixture must pass regardless.'
    RecordingControls = 'Select the sample window in the native picker and start with sound off. Start must follow the visible three-second countdown. Cancel during the countdown and check that no stream starts. In a fresh run, pause and resume, then use the registered recording shortcut to stop. The accepted shortcut appears briefly. Other keystrokes never appear. The resulting MP4 contains only the selected source, omits the pause interval, and has no microphone audio. Discard in a second run and confirm there is no attached file.'
    FocusedEdit = 'In a synthetic two-field standard Edit window, select range A. Press Write in the task panel. During confirmation change the original field to range B without switching the top-level window. Approve and verify targetChanged with zero edits. Repeat while switching the focused child, then with no change. Only the unchanged case may write at A. Declining must leave both fields unchanged.'
    LongReview = 'On a synthetic picker source, start OCR or Sensitive Preview and attempt Long before it completes. Long must stay disabled through unresolved results. Apply and verify the covered area stays hidden and Long remains unavailable. On a clean scan start Long and verify the stitched result scans its new pixels. With a scan explicitly canceled before any finding, local Save must work and text commands require review. An independent ordinary capture must still allow Long.'
    TrayDialogs = 'During a user-selected synthetic recording, select Quit from the tray and then a configured synthetic plugin command which requires confirmation. Neither confirmation nor a fallback error box may appear in the capture or the live desktop. Stop recording and try again. Declining Quit keeps the shell open. Declining the command must not run it. An open confirmation must prevent starting a second capture.'
    RecordingHotPlug = 'Enable the test microphone, start with the sample window selected, and disconnect or change the endpoint. The audio status must reflect the disappearance without silently enabling a different source. Reconnect, verify state recovery, stop, and confirm the resulting MP4 opens. Repeat across two start/stop cycles.'
    LockScreen = 'Start recording the sample window and lock Windows. The job must stop and discard without continuing to collect frames or audio on the locked or secure desktop. Unlock and start a fresh recording. Capture must require a new source selection and work again.'
    Editor = 'Open a generated image containing coloured sample rectangles and example.invalid text. Use crop, arrows, text and undo/redo, then verify Save affects only the current edited image. Scan a Latin word, drag over its middle characters and verify the selection. Preview sensitive areas and confirm Save is disabled while previewing. Apply, scan again, and verify the saved crop has an opaque mosaic. Switch tool without drawing after a sensitive result and check that Run command stays blocked. Reopen a saved editor resource and undo an ordinary annotation. After applied redaction, re-open and confirm the masked area cannot be restored by Undo. Close during a scan and confirm the old result cannot populate a newly opened editor.'
}
$failed = 0
$unverified = 0
foreach ($case in $cases.GetEnumerator()) {
    Write-Host "`n$($case.Key)"
    Write-Host $case.Value
    $result = (Read-Host 'Enter PASS, FAIL, or UNVERIFIED').Trim().ToUpperInvariant()
    switch ($result) {
        PASS { Write-Host "$($case.Key) PASS" }
        FAIL { Write-Host "$($case.Key) FAIL"; $failed++ }
        default { Write-Host "$($case.Key) UNVERIFIED"; $unverified++ }
    }
}
if ($failed -gt 0 -or $unverified -gt 0) {
    throw "$failed failed and $unverified unverified manual assertions."
}
Write-Host 'Automated fixtures and all manual assertions passed.'
