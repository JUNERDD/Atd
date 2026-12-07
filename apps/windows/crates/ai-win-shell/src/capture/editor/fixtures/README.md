# Windows M5 capture and shortcut checks

Run from the repository root with the pinned Rust toolchain and Node.

```sh
node apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/portable.mjs
```

The portable suite executes the production modules for key-release timing, audio activation
cancellation and retry, OCR geometry, sensitive-area recognition and coverage, image history,
the expiry of text actions, tray status, notification actions, media byte ranges, bounded OLE
reads, clipboard privacy, and post-frame control evidence. On non-Windows hosts it also runs
the long screenshot stitcher. On Windows, Cargo runs that module with its native UIA integration. It creates one temporary Rust harness outside the repository and
removes it on exit. WinRT OCR, physical input hooks, WASAPI and Media Foundation are exercised on
Windows through separate checks.

Use PowerShell 7 on each native Windows 10 21H2+ or Windows 11 22H2+ x64 and arm64 test machine
with an unlocked desktop, the pinned Rust toolchain for that CPU, local offline Cargo
dependencies, the MSVC toolchain and Node. The native fixtures verify real registration
suspension and re-registration, rejection of a forged hotkey queue message, sensitive-image export controls, the editor’s
supplied-pixel and teardown behavior, and H.264/AAC output written by Media Foundation.

```powershell
pwsh -File apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/windows.ps1
pwsh -File apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/windows.ps1 -Interactive
```

Use an isolated Windows test account or disposable VM and a local test build for the interactive
run. Prepare a sample image or window with Latin and Chinese text (for example, `BC` in
`ABCD`, `person@example.invalid`, and `手机号：13800000000`), a synthetic audio source, and a
microphone that can be disconnected or switched. Select only the sample source. Fixture results
show the Windows build and CPU architecture. An interactive failure or unverified assertion
returns a nonzero status. A successful automated run alone leaves the interactive gates open.
