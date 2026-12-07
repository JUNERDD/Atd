# Windows tray and notification verification

Run both commands from the repository root on each supported Windows architecture. These tests
use synthetic payloads and a temporary storage directory. They do not install a COM server or show
a system notification.

```powershell
cargo test --locked --offline -p ai-win-shell --bin atd-shell -- tray::
cargo test --locked --offline -p ai-win-shell --bin atd-shell -- notifications::
```

For Explorer and Toast delivery, use a disposable local user with the Windows installer and
synthetic Atd tasks. A custom `AI_AGENT_DATA_DIR` deliberately disables notifications because the
user's system notification identity would otherwise be shared with that test profile.

1. Show and hide the task panel from the icon with a mouse and keyboard. Open the context menu by
   right click and with the keyboard. Check that a canceled menu leaves focus in the notification
   area, Settings and Welcome Guide open, and declining Quit leaves the app running.
2. Add and remove status contributions from a fixture plugin. Verify its symbol and tooltip, and
   verify that clicking a command first opens the native dialog with its plugin and command name
   and ID. Press Enter without moving focus, press Escape, and select Cancel on separate attempts.
   Each must leave the command unrun. Selecting OK may run only that command, once. An item
   without a command still opens the plugin settings. Use a synthetic tray callback in the
   test fixture and verify it alone cannot cause a command. Change the contribution, command
   definition, service generation, or Panel document during the dialog. OK must be inert.
   Change Windows' system color, switch displays at different DPI, and restart Explorer from Task
   Manager. Expect one main icon and one per current plugin afterward. Replace the Panel document
   and verify the previous contributions are gone until the new document has synchronized.
3. Turn on notifications in Atd Settings and Windows Settings using the trusted installer.
   Verify that the installer supplies the expected MSIX identity and COM class and launches the
   signed `Atd.exe` from its registered effective package directory. Try a loose executable named
   `Atd.exe`, a developer build, a package from another publisher, a different managed executable,
   and an executable with a missing or different certificate. Each must leave native Toast
   unavailable, produce no new per-user COM or Start menu entries, and keep the shell usable.
   A custom profile or an unconfigured signer pin must also keep the notification module inactive.
4. Hide the task panel. Run a synthetic task that asks a question with 0, 4, 5 and 6 choices. With
   0 or 4 choices, send typed text and select a suggested answer from separate runs. With 5
   choices, verify each appears as a choice. With 6, select the notification to open the task.
   The active request should receive the exact typed or suggested text once. Decline a synthetic
   approval while it is active, and answer a separate request in the panel. Verify both withdraw
   the matching notification. Verify disabled sound and hidden previews in Windows, including no
   inline action when the preview is hidden.
5. Quit while a synthetic notification remains in Notification Center. Select its body while Atd
   is closed. Once the shell and Panel are ready, expect the same live conversation to open.
   Repeat with a removed task and expect no task to open. After a bundled service restarts, an
   old inline action may open the verified task for review and must not submit the old reply or
   decision. Disable notifications or invalidate the Panel while a reply is queued and verify
   the stale generation does not dispatch. Inject queue saturation in the test fixture. Before
   the worker accepts the job, the notification and its correlation must stay available and
   no request may be sent. Once a slot opens, the still-current action may dispatch once after
   correlation consumption. Repeating the same activation must be inert.
6. Repeat on Windows 10 21H2+ and Windows 11 22H2+, x64 and arm64, for package identity when an
   identity-bearing installer is available. For that path, the package manifest supplies the
   registered COM executable and the Windows AUMID.
