import AICore
import AppKit

/// The task panel's visibility, Finder/Dock item imports, and summon placement
/// (``PanelPlacement``): the settings page reads placement in `app.state` and changes it with
/// `window.setPlacement`, while ``PanelWindowController/placement`` applies changes from the next
/// summon.
extension ShellController {
  /// Files and folders from the Finder service, a drop on the Dock icon or `open -a`: the panel
  /// shows as it is, and the items go into its composer once imported, never sent by
  /// themselves.
  func openItems(_ urls: [URL]) {
    guard !urls.isEmpty else { return }
    showPanel()
    attachments.importOpened(urls)
  }

  /// Shows the panel where it is, as Show task panel and the page's `window.show` do.
  func showPanel() {
    _ = presentPanelIfAvailable()
  }

  /// A handoff from a floating surface keeps its source until the panel is on screen.
  func presentPanelIfAvailable() -> Bool {
    guard !systemPanels.isOpen, !screenshots.isCapturing else { return false }
    panel.show()
    return panel.isVisible && panelHost.webView.window?.isVisible == true
  }

  func hidePanel() {
    guard !systemPanels.isOpen, !screenshots.isCapturing else { return }
    panel.hide()
  }

  /// `app.state`'s `panelPlacement`.
  func panelPlacementState() -> AppStateResult.PanelPlacement {
    switch panel.placement {
    case .bottomRight: .bottomRight
    case .center: .center
    case .lastPosition: .lastPosition
    }
  }

  /// `window.setPlacement`: the setting as applied.
  func setPanelPlacement(_ placement: WindowSetPlacementParams.Placement)
    -> WindowSetPlacementResult
  {
    switch placement {
    case .bottomRight: panel.placement = .bottomRight
    case .center: panel.placement = .center
    case .lastPosition: panel.placement = .lastPosition
    }
    let applied: WindowSetPlacementResult.Placement =
      switch panel.placement {
      case .bottomRight: .bottomRight
      case .center: .center
      case .lastPosition: .lastPosition
      }
    return WindowSetPlacementResult(placement: applied)
  }
}
