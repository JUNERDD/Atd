# Windows selection protocol fixtures

Run from the repository root with its pinned Node, pnpm and Rust toolchains.

```sh
pnpm --filter @atd/plugin-kit --filter @atd/agent-contracts --filter @atd/app-kit --filter @atd/agent-service build
node --test apps/windows/crates/ai-win-shell/src/selection/fixtures/service-route.mjs
node --test apps/windows/crates/ai-win-shell/src/selection/fixtures/wps-wire.mjs
```

The selection service test exercises the production broker, approval HTTP route and authenticated shell socket. It asserts that approval precedes forwarding, that the service preserves a hidden-panel refusal, that declining suppresses forwarding, and that cancellation retires the exact native call ID. Its shell provider replies are synthetic.

The WPS test runs the production add-in script against a synthetic WPS object model over the existing authenticated local transport. It sends the resulting service samples to the production Rust parser. It checks signed-to-unsigned HWND conversion, fresh request matching, same-caption window replacement and expired evidence. Cargo builds the fixture offline in a temporary directory.

On a disposable interactive Windows runner, also exercise the shell fixtures for both WPS and Selection.

```powershell
cargo test --locked --offline -p ai-win-shell selection::service::tests
cargo test --locked --offline -p ai-win-shell wps_sample::tests
```

Native consent, cancellation through the owner dialog, UI Automation and installed WPS behavior still need Windows 10/11 x64 and ARM64 runs.

For the native consent check, use only a disposable test profile and a synthetic paragraph in a regular unelevated editor. The shell control fixtures can confirm generation and cancellation transport separately.

```powershell
cargo test --locked --offline -p ai-win-shell lifecycle_tests
cargo test --locked --offline -p ai-win-shell native_image_only_editor_keeps_local_selection_without_dispatching_remote_actions -- --ignored
```

1. Leave the synthetic selection focused with the panel hidden. Invoke one renderer or plugin selection read through the authenticated service. Expect one focused native dialog naming the requester and external application. Approve it and verify that the exact synthetic selection returns. Repeat with a broker-approved task while the panel is hidden and verify the shell refuses without opening a dialog.
2. Decline in the native dialog and verify no selection returns. While a fresh dialog is open, cancel the service request through its original caller or disconnect its control connection. Expect that same dialog to close through the host Watch, with no success reply. Reissue the request to verify no duplicate Watch leaked.
3. Repeat after focusing another application, changing the focused control, locking the desktop or selecting a password field. The read must fail closed and leave the clipboard untouched.
