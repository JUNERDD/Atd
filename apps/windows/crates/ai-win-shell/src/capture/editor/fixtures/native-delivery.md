# Windows capture recovery verification

From the workspace root, build the existing agent service dependencies if its test harness cannot load them. The test starts a disposable service on a loopback port, creates sparse files in the OS temporary directory, and removes its files and data on completion.

```sh
node --test apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/native-delivery.mjs
```

The service must accept exactly 64 MiB, refuse 64 MiB + 1 with `tooLarge`, and accept the same path after a `missing` failure once it contains a synthetic file. The host model test runs the same production Rust modules as the shell against the local filesystem. It checks timeout before the first paint, a full import channel and retry, original versus duplicate resource cardinality, interrupted copy and cleanup, revocation before commit, and a competing file created after staging. Configured save folders use a recognizable UTC timestamp through milliseconds. The explicit chooser preserves the selected filename and returns a conflict if the name already exists. Windows-specific filesystem and UI checks use the actual shell crate and Win32 APIs.

```powershell
pwsh -File apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/native-delivery.ps1
pwsh -File apps/windows/crates/ai-win-shell/src/capture/editor/fixtures/native-delivery.ps1 -Interactive
```

Run the native checks in a disposable, unlocked interactive Windows desktop. Use the native architecture on Windows 10 21H2+ and Windows 11 22H2+ for both x64 and arm64. The native runner checks that the standard fallback accepts explicit actions, both modal dialogs close on revocation, saved bytes cannot be read while staged on Windows, and a reparse folder or a racing same-name file cannot receive capture bytes. The interactive pass covers user cancellation with an actual slow copy, media larger than the attachment limit, replacement of the authenticated service or the original renderer document during recovery, and the normal result-card workflow. Mark any scenario without evidence as unverified.
