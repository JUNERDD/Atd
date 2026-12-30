import AICore

/// Panel-open entry attribution for opt-in `panel.opened` usage telemetry: tags the next hidden →
/// visible transition before the panel opens and consumes or clears it on every visibility change.
extension ShellController {
  /// Records the entry point for the next hidden → visible panel transition. Ignored while the
  /// panel is already visible so an in-place re-show cannot overwrite the active open entry.
  func notePanelOpenEntry(_ entry: WindowVisibilityEvent.Entry?) {
    guard !panel.isVisible else { return }
    pendingPanelOpenEntry = entry
  }

  /// Handles `PanelWindowController.onVisibilityChange`, publishing visibility with its attributed
  /// open entry and updating panel-dependent controllers.
  func handlePanelVisibilityChange(_ visible: Bool) {
    releaseNotes.panelVisibilityChanged(visible)
    publishPanelVisibility(visible)
    // A command the page took to the panel ends its shortcut's press capsule.
    if visible { commandProgress.panelShown() }
    if visible { taskActivity.readShownConversation() }
    panelFocus.panelVisible(visible)
    notificationsPanelVisibility(visible)
  }

  /// Publishes `window.visibility` to the panel page, consuming `pendingPanelOpenEntry` on a
  /// hidden → visible transition (defaulting to `.other`) and clearing it when hidden.
  func publishPanelVisibility(_ visible: Bool) {
    if visible {
      let entry: WindowVisibilityEvent.Entry
      if panelWasVisible {
        entry = activePanelOpenEntry ?? .other
      } else {
        entry = pendingPanelOpenEntry ?? .other
        activePanelOpenEntry = entry
        panelWasVisible = true
      }
      pendingPanelOpenEntry = nil
      panelHost.setState(.windowVisibility(.init(visible: true, entry: entry)))
    } else {
      panelWasVisible = false
      pendingPanelOpenEntry = nil
      activePanelOpenEntry = nil
      panelHost.setState(.windowVisibility(.init(visible: false)))
    }
  }
}

extension WindowVisibilityEvent.Entry {
  init(_ entry: WindowShowParams.Entry) {
    switch entry {
    case .shortcut: self = .shortcut
    case .statusItem: self = .statusItem
    case .miniPanel: self = .miniPanel
    case .onboarding: self = .onboarding
    case .command: self = .command
    case .other: self = .other
    }
  }
}
