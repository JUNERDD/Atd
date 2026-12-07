# Windows recording countdown and shortcut badge

Run these checks from an interactive Windows desktop in the checkout. The native HUD fixture
opens a synthetic owner and disposable HWND, paints through Direct2D, checks no-activation
styles, then delivers a synthetic cancel click to that fixture only. No recording starts.

```powershell
cargo test --locked --offline -p ai-win-shell --bin atd-shell -- recording::native_hud:: --include-ignored
cargo test --locked --offline -p ai-win-shell --bin atd-shell -- recording::countdown::
cargo test --locked --offline -p ai-win-shell --bin atd-shell -- recording::stop_shortcut::
```

On Windows 10 21H2+ and Windows 11 22H2+ with both x64 and arm64, start from a synthetic
selectable source in an isolated installed build.

- Use the recording command with the renderer hidden and with it visible. Confirm the setup
  card, verify the native window shows 3, 2, 1 for complete seconds after first paint, and
  verify that no media is sampled before the countdown ends and active controls have painted.
- Click Back and Cancel during different counts. Back returns to setup and Cancel leaves no
  recording or audio lease. If the display becomes unavailable before first paint, capture
  must stay stopped. Confirm the action or focus in the selected app stays unchanged.
- Move between 100% and 150% displays, including a display with a negative origin. Check the
  number and button hit positions, Windows High Contrast palette and readable opaque fallback.
- Register a Record shortcut on the existing settings path. During active recording invoke
  it once and verify the native keycap is the actual registered chord, fades after the short
  acknowledgment, and the recording finalizes once. Try a stale shortcut generation, a
  second press, and a shortcut while the discard confirmation has focus. Verify no keycap or
  recording stop is emitted for rejected invocations.
- Verify DWM excludes the HUD and the static recording controls from a captured source, and
  all countdown or keycap windows disappear on cancellation, panel close, or service loss.

Cross-compilation checks the native API calls and fixtures. It does not execute the HWND,
Direct2D, accessibility appearance, or recording behavior on Windows.
