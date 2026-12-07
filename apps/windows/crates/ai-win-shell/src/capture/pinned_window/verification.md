# Windows pinned-screenshot opacity

Run the synthetic layered HWND fixture on an interactive Windows desktop. It reads the
actual configured window alpha and caption, without selecting a capture source.

```powershell
cargo test --locked --offline -p ai-win-shell --bin atd-shell -- capture::pinned_window:: --include-ignored
```

Use a synthetic image as the capture source on Windows 10 21H2+ or Windows 11 22H2+, on x64 and
arm64.

- Pin the result. Confirm the title is 100%, the footer remains visible, and the entire image
  fits above the footer.
- Scroll down three notches while holding Ctrl. Confirm the title is 70%, the window blends
  into the desktop, and its size stays the same. Regular wheel changes size only. Continue
  to both opacity limits. Exercise the fractional deltas on a precision trackpad.
- Toggle Reduce transparency and High Contrast through Windows settings. Verify the title
  shows 100% and the pin becomes opaque, and the requested opacity returns afterward. Confirm
  the system foreground remains on the original window.
- Move the pin across a 100% and a 150% display with a negative origin, remove the secondary
  display, and confirm the pin and footer remain on the work area. Verify capture exclusion
  before and after adjusting opacity. Close or invalidate the original Panel and confirm the
  pin disappears.

Cross-compilation does not execute layered alpha, DWM capture exclusion, or input on Windows.
