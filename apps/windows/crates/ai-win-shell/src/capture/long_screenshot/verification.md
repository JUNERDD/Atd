# Windows long screenshot verification

Run the algorithm fixtures from the repository root on each supported Windows target.

```powershell
cargo test --locked --offline -p ai-win-shell --bin atd-shell -- capture::long_screenshot::
```

Use a disposable Windows user and an offline fixture document with individually numbered rows,
a sticky header and footer, and sections that repeat exactly. Test Windows 10 21H2+ and Windows
11 22H2+ on native x64 and arm64.

1. Choose the fixture through the OS capture picker. Scroll down in small steps, scroll up inside
   the recorded area, then scroll beyond the initial top. Expect exactly one copy of each row and
   the header and footer to appear once at the ends. Verify the imported image agrees with the
   capture result.
2. Jump beyond the available overlap, then return. Ambiguous repeated sections and frames with
   insufficient overlap must leave the previous image intact. Revisiting a frame with verified
   overlap should resume stitching.
3. Continue until the pixel limit is reached. Verify the result contains at most 32,000,000
   pixels, has complete rows and can still be exported. Resize or close the selected source, or
   cancel capture during processing. Verify the old source is never replaced implicitly.
4. Separately offer to auto-scroll the foreground window. Verify the app and window handle shown
   in the confirmation match the observed target. Cancel or dismiss the confirmation, and repeat
   with a password control, a protected window, a higher-integrity process, an unresponsive
   provider, and nested vertical scroll controls. None may move. Unsupported providers should
   leave manual scrolling usable.
5. Confirm a window with one supported scroll control. Verify the cursor and focus stay put and
   the one selected control advances. Exercise Escape, a mouse gesture, a change to another
   window, Windows lock, and closing the capture surface while an increment is pending. Verify
   that no further increment is issued and the foreground input lease is released when the native
   call settles. Reaching the end should stop auto-scroll without selecting another control.
