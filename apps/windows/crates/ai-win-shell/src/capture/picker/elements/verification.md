# Windows control-region capture verification

Run the native synthetic geometry and confirmation-label fixtures from the checkout.

```powershell
cargo test --offline --locked -p ai-win-shell --bin atd-shell -- capture::picker::elements::
```

The tests cover mixed-DPI physical rectangles with a negative desktop origin, ambiguous
origins, frame-size mismatch, partially outside controls, and control characters in the
displayed window caption.

Use an isolated account and an installed build with the Windows programmatic graphics
capture capability. Open a disposable native fixture window with a title and explicit UIA
bounds for several synthetic controls. Deliberately focus the fixture, choose **Select a
control**, and confirm only after checking the process and window caption. Allow the Windows
permission request. Verify the system sharing border is shown and selecting one control
crops to its physical bounds on a 100% display and a mixed-DPI secondary display with a
negative origin. Verify ordinary drag and whole-image actions use the same frozen frame.

Repeat using Denied, an unavailable API/capability, a protected window, an elevated window,
a focused password control (including a custom UIA password provider), a changed foreground
or focus, a minimized or cloaked window, and a window moved or resized during source setup
or region selection. The control route must stop and must not open the standard system
picker. Cancel the separate app confirmation and the Windows consent prompt. Verify no
capture begins, then repeat with explicit consent and verify a fresh result. Run the ordinary
system picker independently and select a source without any UIA inspection.

Record Windows 10 21H2 and Windows 11 22H2 or later on x64 and arm64. Builds without the
runtime Programmatic API must omit the control-specific option; builds missing manifest
authorization must surface denial when attempted. Cross-compilation does not execute COM,
WGC, the system consent flow, or UIA providers.
