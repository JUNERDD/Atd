# Windows local media preview verification

Run the local media fixtures without the product, a browser profile, or a service process.

```powershell
cargo test --locked --offline -p ai-win-shell --bin atd-shell -- app::module_windows::overlays::media::
```

The fixtures exercise the range parser, private hard-link identity and encoding check, and the
real IStream range read, seek, clone, and revocation methods. They verify partial EOF, a
request larger than the 64 KiB scratch buffer, and temporary-file removal with a COM stream
still held. They use temporary local files and synthetic endpoint metadata and issue no HTTP
request.

In an isolated Windows account with the normal app installed, take a long screenshot of a
synthetic document and record a short clip of a synthetic window. After successful import,
open both local preview cards. Verify that the image zooms in and out and scrolls without
changing its original resolution. Verify that the clip starts only when played, pauses, and
seeks to an arbitrary offset and to near the end. Dismiss with Escape and the close button.

While a clip is playing, close or invalidate the Panel document. Repeat after replacing the
authenticated service endpoint. The overlay and subsequent reads must stop, and no old preview
may open in the replacement document. Create a new result and verify it starts a fresh preview.
Use an unrelated local file, symbolic link, non-fixed drive, and a renamed file of the wrong
encoding as negative fixtures. Preview must fail without exposing a pathname or making a
network request. Test on Windows 10 21H2+ and Windows 11 22H2+, x64 and arm64.
