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
      host.onDocumentUnload = { [weak bridge, weak host] in bridge?.shell?.voice.unload(host) }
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

  /// Native links, including Atd for Chrome, can target an already open Settings window.
  func openSettingsSection(_ section: String) {
    _ = openSettings(
      fragment: SettingsWindowController.fragment(commandId: nil, section: section),
      steering: .settingsOpenSection(.init(section: section)))
  }

  /// A plugin's page, for its notifications, the status menu's background section and the
  /// service (`shell.present`): a new settings window opens at it
  /// (``SettingsWindowController/fragment(pluginId:)``); an open one comes forward and its page is
  /// steered there with `settings.openPlugin`. Whether the window opened or came forward.
  @discardableResult
  func openPluginSettings(_ pluginId: String) -> Bool {
    openSettings(
      fragment: SettingsWindowController.fragment(pluginId: pluginId),
      steering: .settingsOpenPlugin(.init(pluginId: pluginId)))
  }

  /// The install review of a preview the service made (`shell.present`, `atd plugin push`), opened
  /// like ``openPluginSettings(_:)``: at ``SettingsWindowController/fragment(previewId:)``, or with
  /// `settings.openPluginReview`. Nothing installs until the person confirms on that page.
  func openPluginReview(_ previewId: String) -> Bool {
    openSettings(
      fragment: SettingsWindowController.fragment(previewId: previewId),
      steering: .settingsOpenPluginReview(.init(previewId: previewId)))
  }

  /// The install review of a catalog plugin from an `atd://plugins/<slug>` link, opened like
  /// ``openPluginReview(_:)``: at ``SettingsWindowController/fragment(installSlug:)``, or with
  /// `settings.openPluginInstall`. Nothing installs until the person confirms on that page.
  @discardableResult
  func openPluginInstall(_ slug: String) -> Bool {
    openSettings(
      fragment: SettingsWindowController.fragment(installSlug: slug),
      steering: .settingsOpenPluginInstall(.init(slug: slug)))
  }

  /// A new window opens at `fragment`; an open one comes forward and `event` steers its page.
  private func openSettings(fragment: String, steering event: NativeEvent) -> Bool {
    let wasOpen = settings.isOpen
    guard openSettings(fragment: fragment) else { return false }
    if wasOpen { settings.host?.send(event) }
    return true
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
