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
2. Decline in the native dialog and verify no selection returns. While a fresh dialog is open, cancel the service request through its original caller or disconnect its control connection. The transport revokes the original invocation immediately. The dedicated prompt thread must select No on its own dialog, the STA must remain responsive, and the pending request must produce no selection text. Immediately reissue an authorized request after the decline. The cached UIA element must not keep the device busy. While an actual UIA job is blocked, retry must stay busy until the job returns.
3. Repeat after focusing another application, changing the focused control, locking the desktop or selecting a password field. The read must fail closed and leave the clipboard untouched.

The ancestry, focused-write, and drop recovery models run on any build host via Cargo.

```sh
cargo test --locked -p ai-win-shell selection::
cargo test --locked -p ai-win-shell win32::file_drop::promised_drop::queue::budget
```

Run the native fixtures on an interactive Windows build runner for each supported OS and architecture.

```powershell
cargo test --locked --offline -p ai-win-shell native_edit_fixture_does_not_admit_a_password_parent -- --ignored --test-threads=1
cargo test --locked --offline -p ai-win-shell blocked_get_data_retires_and_a_new_document_delivers_its_own_image -- --ignored --test-threads=1
```

The Edit fixture walks the real UI Automation raw view over synthetic native Edit windows. The drop fixture leaves one real COM `GetData` call blocked after its deadline, advances the document, and verifies the new import succeeds while the old source remains blocked. On a clean native desktop, also drag an existing local file and a virtual file from an async-capable application, paste an image, and change the panel document while a slow source is preparing. Check that only the originating panel can receive the import. Actual external providers, system clipboard ownership, and Windows COM cancellation remain part of native verification.

Run the service provider with synthetic delayed UIA and consent responses on the build host:

```sh
node --test apps/windows/crates/ai-win-shell/src/selection/fixtures/service-async.mjs
```

This exercises production scheduling, device leases, window-change revocation and late-result rejection. The native Yes/No dismissal is a separate test with a real synthetic owner and a message pump on an interactive Windows desktop:

```powershell
cargo test --locked --offline -p ai-win-shell revoking_a_live_yes_no_prompt_closes_it_without_user_input -- --ignored --test-threads=1
```

For focused writes, run the native Edit fixture that changes the selection or the child HWND
under the same top-level window, and confirm an unreadable window style is rejected.

```powershell
cargo test --locked --offline -p ai-win-shell native_edit_fixture_press_binds_child_selection_and_checked_style -- --ignored --test-threads=1
```

On each disposable Windows runner, use a standard Unicode Edit control with synthetic text.
Invoke Replace from the Atd transcript and leave its native approval open. Use the fixture
application to move the original selection to another range in the same child, then repeat with a
replacement child under the same root. Approving must report that the original target changed,
with no inserted text. Repeat without changing the field and expect the answer at the original
selection. Declining, cancelling, or closing the panel should leave synthetic text untouched
and permit a new request against a freshly chosen field.
