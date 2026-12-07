# Windows control-region capture verification

Run the native synthetic geometry and confirmation-label fixtures from the checkout.

```powershell
cargo test --offline --locked -p ai-win-shell --bin atd-shell -- capture::picker::elements::
```

The tests cover the five native access results, unknown capability values, revocation before
a prompt, and rejection of stale post-frame evidence. Geometry cases include mixed-DPI
physical rectangles with a negative desktop origin, ambiguous origins, frame-size mismatch,
and controls outside a verified ancestor. A confirmation fixture checks caption sanitizing.

Use an isolated account and an installed build with the Windows programmatic graphics
capture capability. Open a disposable native fixture window with a title and explicit UIA
bounds for several synthetic controls. Deliberately focus the fixture, choose **Select a
control**, and confirm only after checking the process and window caption. Allow the Windows
permission request. Verify the system sharing border is shown and selecting one control
crops to its physical bounds on a 100% display and a mixed-DPI secondary display with a
negative origin. Verify ordinary drag and whole-image actions use the same frozen frame.

On both Windows 10 21H2 x64 and arm64, verify the installed OS without the Programmatic API
shows the unsupported message and keeps the separate system picker. On Windows 11 22H2 or
later, run these cases independently on x64 and arm64.

- With **UserPromptRequired**, opening the card and clicking **Select a control** neither asks
  Windows nor starts capture. The exact process and title appear before confirmation. Confirm
  once and verify one Windows permission request. Try Allow, Deny, and Cancel separately.
- With **Allowed**, the same per-window confirmation is required and shows no Windows permission
  prompt. Change the permission to **UserPromptRequired** after the allowed confirmation card
  opens. The attempt stops without asking, and a new attempt requires fresh confirmation.
- Try an installation without the manifest declaration, a user denial, and a policy denial.
  Verify each reason is distinguished, the control switch is unavailable, and no prompt or
  capture starts. Reject an unknown capability result without prompting.
- Revoke access or close the target before the first frame, during the post-frame UIA readback,
  and while the nonactivating region picker is visible. Verify the candidate rectangles and
  frozen frame are discarded. Separately switch, move, resize, minimize, or change focus in the
  target window to invalidate the attempt.
- Try an elevated, display-protected, or cloaked window, a focused password control, and a
  password-marked raw ancestor omitted from the UIA control view. Also try a visible provider
  with missing or zero bounds and a child rectangle outside its verified ancestor. Such
  branches provide no selectable region. Verify a known password provider aborts control capture
  and that a rectangle discovered only during the post-frame read is never offered.
- Run the ordinary system picker independently and select a source without UIA inspection.
  The control route never opens it on denial.

Cross-compilation does not execute COM, WGC, the system consent flow, or UIA providers.
