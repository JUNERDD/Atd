# Windows folder picker verification

Run the production preference store, worker cancellation, and lease models on the host with temporary data.

```sh
node apps/windows/crates/ai-win-shell/src/capture/preferences/verify.mjs
```

The five tests cover the location store, rejected late selection, cancellation without a write, an accepted synthetic folder with writable output, and device lease retention until worker exit. Test dependencies come from the local Cargo cache.

On an unlocked Windows 10 21H2+ or Windows 11 22H2+ desktop, use the native architecture. Run each filter from the workspace root. Each command must report one passed test.

```powershell
cargo test --locked --offline -p ai-win-shell --target $target selected_capture_folder_grants_actual_local_create_permission
cargo test --locked --offline -p ai-win-shell --target $target native_save_location_picker_cancels_while_owner_sta_pumps -- --ignored
```

In a disposable profile, choose a synthetic writable folder from Settings, verify that it becomes the current destination, and save a synthetic capture there. Open the picker again and cancel. The current destination and remembered folders must stay the same. Repeat while closing or reloading the original Settings or Panel document. The old picker must close and its choice must never reach the new document. Opening another picker must work after the first worker exits. A reparse, nonlocal, or unwritable location must fail without changing the stored destination. The harness does not start a development app.
