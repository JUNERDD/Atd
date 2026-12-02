import AICore
import AppKit

/// Opening and closing the settings window, for the bridge (`settings.open`, `settings.close`)
/// and for the shell's own menus and notifications.
extension ShellController {
  static func makeSettingsWindow(
    services: ShellServices,
    trust: AccessibilityTrust,
    screenRecording: ScreenRecordingTrust,
    bridge: ShellBridge
  ) -> SettingsWindowController {
    SettingsWindowController { fragment in
      let host = WebViewHost(
        role: .settings, fragment: fragment, services: services, bridge: bridge)
      host.setState(.accessibilityTrust(.init(trusted: trust.isTrusted)))
      host.setState(.screenRecordingTrust(.init(trusted: screenRecording.isTrusted)))
      bridge.shell?.replayPins(to: host)
      bridge.shell?.replayComputer(to: host)
      bridge.shell?.replayMiniPanel(to: host)
      return host
    }
  }

  /// A new settings window opens `commandId`'s editor or `section`; an open one keeps its page,
  /// which the page's own window message steers.
  func openSettings(commandId: String?, section: String?) {
    openSettings(
      fragment: SettingsWindowController.fragment(commandId: commandId, section: section))
  }

  /// A plugin's page, for its notifications and the status menu's background section: a new
  /// settings window opens at it (``SettingsWindowController/fragment(pluginId:)``); an open one
  /// comes forward and its page is steered there with `settings.openPlugin`.
  func openPluginSettings(_ pluginId: String) {
    let wasOpen = settings.isOpen
    guard openSettings(fragment: SettingsWindowController.fragment(pluginId: pluginId)), wasOpen
    else { return }
    settings.host?.send(.settingsOpenPlugin(.init(pluginId: pluginId)))
  }

  /// Whether the window opened or came forward.
  @discardableResult
  private func openSettings(fragment: String) -> Bool {
    // The settings window would activate and order in against the capture overlays.
    guard !screenshots.isCapturing else { return false }
    settings.onOpenChange = { [weak self] closingWindow in
      self?.settingsOpenChanged(closingWindow: closingWindow)
    }
    settings.open(fragment: fragment, title: ShellStrings.shared.text(.windowSettingsTitle))
    return true
  }

  func closeSettings() { settings.close() }

  private func settingsOpenChanged(closingWindow: NSWindow?) {
    presence.applyDockVisibility(windowOpen: keepsDockIcon, closingWindow: closingWindow)
  }
}
