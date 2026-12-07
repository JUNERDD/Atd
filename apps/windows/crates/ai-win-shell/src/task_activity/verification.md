# Windows task activity verification

The focused test below runs the production request model with synthetic service snapshots.

```powershell
cargo test --locked --offline -p ai-win-shell --bin atd-shell -- task_activity::
```

On Windows 10 21H2+ and Windows 11 22H2+, repeat with the platform's native x64 or arm64 build in
a disposable user. Open Active tasks from the tray and from the Mini Panel. Use fixture tasks that
need input or confirmation, alongside a running task and a recently finished task.

1. Verify distinct status groups and exact task titles. Select a row and open its conversation.
   After reading a terminated run in the panel, verify it leaves the activity list.
2. Submit a typed answer and select a suggested answer on separate requests. While typing,
   verify the activity window alone accepts keys. Select Skip on another request. Verify each
   operation changes only the selected pending request at the displayed revision, and that focus
   returns to the live window that previously held it when the activity input closes.
3. Decline a synthetic confirmation, then approve an ordinary fully described tool or file
   request once. Verify the decision is limited to the visible request. A clipped, flagged, or
   more complex approval should require opening the task for review before granting it.
4. Queue a follow-up and stop that run from its activity card. Verify the queued text returns to
   its own draft and no other run stops. Use a service failure to confirm that unconfirmed
   cancellation can be retried and no terminal state is simulated.
5. Disconnect the authenticated service and reconnect while the card is open. Verify the card
   shows the disconnected state immediately, then reflects the fresh full snapshot. An old button
   or request revision must be inert. Close the owning Panel document while the card is open and
   confirm the card closes and releases focus.
