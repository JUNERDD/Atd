import AICore
import AppKit

/// A privacy permission the guide can lead to: its Privacy & Security page and its name there.
/// The raw value is how ``StaleGrantRecovery`` records it.
enum PermissionPane: String, CaseIterable {
  case accessibility
  case screenRecording

  var settingsURL: URL? {
    switch self {
    case .accessibility:
      URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
    case .screenRecording:
      URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
    }
  }

  var nameKey: ShellStringKey {
    switch self {
    case .accessibility: .permissionGuideAccessibility
    case .screenRecording: .permissionGuideScreenRecording
    }
  }
}

/// One guide follows System Settings. Accessibility and screen recording offer a drag card.
/// Files & Folders explains the individual choice and returns to the requesting clipboard.
///
/// The panel appears only once System Settings is in front with its window on screen, and steps
/// away whenever another app comes forward (``SettingsWindowTracker``). One guide runs at a time:
/// opening it for another permission replaces it. It ends from the panel's close button, when
/// System Settings quits, and through ``finish(_:)`` once the permission is held.
final class PermissionGuide {
  static let shared = PermissionGuide()

  var onActiveChange: ((Bool) -> Void)?

  private let tracker = SettingsWindowTracker()
  private var panel: PermissionGuidePanel?
  private var pane: PermissionPane?
  private var fileRequest: ClipboardFilePreviews.SettingsRequest?
  private var fileCheck: Task<Void, Never>?
  var awaitingClipboardWindow: Bool { fileRequest != nil && !tracker.hasShownWindow }

  /// The Atd window whose row opened the guide: the welcome guide or the settings window.
  private weak var asker: NSWindow?

  private init() {
    tracker.onChange = { [weak self] frame in self?.place(under: frame) }
    tracker.onQuit = { [weak self] in self?.end(returning: false) }
  }

  func open(_ pane: PermissionPane) {
    end(returning: false)
    guard let url = pane.settingsURL else { return }
    let panel = PermissionGuidePanel(.drag(pane))
    panel.onClose = { [weak self] in self?.end(returning: true) }
    self.panel = panel
    self.pane = pane
    asker = NSApp.keyWindow
    NSWorkspace.shared.open(url)
    tracker.start()
    onActiveChange?(true)
  }

  /// Start following before opening the URL so even a synchronous activation
  /// belongs to this visit. Files & Folders has no app-wide grant to recover.
  func showClipboard(
    _ request: ClipboardFilePreviews.SettingsRequest, arbiter: DeviceArbiter,
    onReturn: @escaping () -> Void
  ) {
    end(returning: false)
    let panel = PermissionGuidePanel(.files(sourceApp: request.sourceApp?.name))
    if let source = request.sourceApp {
      panel.onCopyFolder = { arbiter.writeClipboard(source.relativeFolder) }
    }
    panel.onClose = { [weak self] in self?.finishClipboard() }
    panel.onReturn = { [weak self] in
      self?.finishClipboard()
      onReturn()
    }
    self.panel = panel
    fileRequest = request
    onActiveChange?(true)
    tracker.start()
  }

  private func place(under frame: CGRect?) {
    panel?.place(under: frame)
    guard let frame, !frame.isEmpty else {
      fileCheck?.cancel()
      fileCheck = nil
      return
    }
    guard let fileRequest, let panel, fileCheck == nil else { return }
    // Keep the permission check independent of the window's frame rate. A switch
    // away from Settings cancels the check, including a result still in flight.
    fileCheck = Task { [weak self, weak panel] in
      var nextInspection = ContinuousClock.now
      while !Task.isCancelled {
        do { try await Task.sleep(for: .milliseconds(750)) } catch { return }
        guard SettingsWindowTracker.isFrontmost else { continue }
        let status = await fileRequest.status()
        guard !Task.isCancelled, let self, let panel, self.panel === panel else { return }
        switch status {
        case .waiting:
          guard !panel.showingFolderStep, ContinuousClock.now >= nextInspection,
            let id = Bundle.main.bundleIdentifier,
            let app = NSWorkspace.shared.frontmostApplication,
            app.bundleIdentifier == SettingsWindowTracker.bundleIdentifier
          else { continue }
          nextInspection = .now + .seconds(2)
          let row = await SettingsAppRow.inspect(
            pid: app.processIdentifier, appName: panel.appName, bundleID: id)
          guard !Task.isCancelled, self.panel === panel else { return }
          if app.isActive, tracker.isShowingSettings {
            panel.updateFileGuide(row)
          }
          continue
        case .expired:
          finishClipboard()
        case .readable:
          guard tracker.isShowingSettings else { continue }
          panel.onReturn?()
        }
        return
      }
    }
  }

  func finishClipboard() {
    guard pane == nil else { return }
    end(returning: false)
  }

  /// The permission is held: ends its guide, and returns to Atd when the user is still in System
  /// Settings, so the welcome guide or settings row that asked shows the granted state.
  func finish(_ pane: PermissionPane) {
    guard self.pane == pane else { return }
    end(
      returning: NSWorkspace.shared.frontmostApplication?.bundleIdentifier
        == SettingsWindowTracker.bundleIdentifier)
  }

  private func end(returning: Bool) {
    guard let panel else { return }
    fileCheck?.cancel()
    fileCheck = nil
    fileRequest = nil
    tracker.stop()
    panel.close()
    self.panel = nil
    pane = nil
    let asker = self.asker
    self.asker = nil
    onActiveChange?(false)
    guard returning else { return }
    NSApp.activate()
    // Since macOS 14 activation is cooperative and the app now in front may refuse it; ordering
    // the window front regardless still lifts it above that app's windows, without taking focus.
    if let asker, asker.isVisible, asker.canBecomeKey {
      asker.orderFrontRegardless()
      asker.makeKeyAndOrderFront(nil)
    }
  }
}
