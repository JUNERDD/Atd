import AICore
import AppKit

/// The single settings window: glass background, a transparent 52pt unified title bar with the
/// standard traffic lights, and its own renderer web view (loaded at `#settings`). Closing
/// releases the window and its web view; opening again builds a fresh one.
///
/// The title bar is `UnifiedTitleBar`; the page lays its sidebar strip and content header out on
/// that 52pt bar (`settings.css`).
final class SettingsWindowController: NSObject, NSWindowDelegate {
  private var window: NSWindow?
  private(set) var host: WebViewHost?
  private var loadingStage: WindowLoadingStage?
  private let makeHost: (_ fragment: String) -> WebViewHost
  /// Runs after the window is created or released, before an opened window activates the app.
  /// On close, supplies the departing window while AppKit may still consider it key.
  var onOpenChange: ((_ closingWindow: NSWindow?) -> Void)?

  init(makeHost: @escaping (_ fragment: String) -> WebViewHost) {
    self.makeHost = makeHost
    super.init()
    NotificationCenter.default.addObserver(
      self, selector: #selector(screensChanged),
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
  }

  isolated deinit { loadingStage?.stop() }

  var isKey: Bool { window?.isKeyWindow == true }
  var isOpen: Bool { window != nil }

  /// Shows the window, creating it on the display under the cursor when none is open. An open
  /// window keeps its page; `fragment` applies to a new one only.
  func open(fragment: String = "settings", title: String) {
    if let window {
      NSApp.activate()
      if window.isMiniaturized { window.deminiaturize(nil) }
      window.makeKeyAndOrderFront(nil)
      return
    }
    let workArea = Screens.workAreaUnderCursor()
    let window = ShellForegroundWindow(
      contentRect: NSRect(SettingsGeometry.centeredFrame(in: workArea)),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    let host = makeHost(fragment)
    window.title = title
    UnifiedTitleBar.apply(to: window, identifier: "settings.titleBar")
    // The sidebar's 18pt radius plus its 8pt inset (settings.css). Set the native outline
    // before the glass reads it for the rim, keeping AppKit's default if the setter is absent.
    if window.responds(to: NSSelectorFromString("_setCornerRadius:")) {
      window.setValue(26.0, forKey: "cornerRadius")
    }
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = true
    window.isReleasedWhenClosed = false
    window.collectionBehavior = [.fullScreenNone]
    let stage = WindowLoadingStage(
      host: host, window: window, titleKey: .windowSettingsLoading)
    window.contentView = GlassBackground.make(content: stage.view)
    window.delegate = self
    applyMinimumSize(workArea, to: window)
    self.window = window
    self.host = host
    self.loadingStage = stage
    onOpenChange?(nil)
    host.load()
    stage.setWindowVisible(true)
    NSApp.activate()
    window.makeKeyAndOrderFront(nil)
  }

  /// Makes an open window key again unless it is hidden or miniaturized; false when there is
  /// none to focus.
  func focusIfShown() -> Bool {
    guard let window, window.isVisible, !window.isMiniaturized else { return false }
    window.makeKeyAndOrderFront(nil)
    return true
  }

  /// The page a new window opens: `commandId`'s editor (`settings?commandId=…`), otherwise
  /// `section` (`settings?section=…`), otherwise the default page.
  static func fragment(commandId: String?, section: String?) -> String {
    let item =
      commandId.map { URLQueryItem(name: "commandId", value: $0) }
      ?? section.map { URLQueryItem(name: "section", value: $0) }
    guard let item else { return "settings" }
    return fragment([item])
  }

  /// The page of the plugin `pluginId` in Extensions (`settings?section=extensions&plugin=…`):
  /// the section a page that reads only `section` opens, and the plugin whose page it shows.
  static func fragment(pluginId: String) -> String {
    fragment([
      URLQueryItem(name: "section", value: "extensions"),
      URLQueryItem(name: "plugin", value: pluginId),
    ])
  }

  /// The install review of the preview `previewId` in Extensions
  /// (`settings?section=extensions&review=…`), as ``fragment(pluginId:)`` names a plugin's page.
  static func fragment(previewId: String) -> String {
    fragment([
      URLQueryItem(name: "section", value: "extensions"),
      URLQueryItem(name: "review", value: previewId),
    ])
  }

  /// The install review of the catalog plugin `installSlug` in Extensions
  /// (`settings?section=extensions&install=…`), as ``fragment(previewId:)`` names a preview's.
  static func fragment(installSlug: String) -> String {
    fragment([
      URLQueryItem(name: "section", value: "extensions"),
      URLQueryItem(name: "install", value: installSlug),
    ])
  }

  private static func fragment(_ items: [URLQueryItem]) -> String {
    var query = URLComponents()
    query.queryItems = items
    // `URLSearchParams` reads `+` as a space.
    let encoded = query.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    return "settings?" + (encoded ?? "")
  }

  func setTitle(_ title: String) { window?.title = title }

  func close() { window?.close() }

  func windowWillClose(_ notification: Notification) {
    loadingStage?.stop()
    loadingStage = nil
    let closingWindow = window
    host?.close()
    host = nil
    window?.delegate = nil
    window = nil
    onOpenChange?(closingWindow)
  }

  func windowDidBecomeKey(_ notification: Notification) {
    host?.setState(.windowActive(.init(active: true)))
  }

  func windowDidResignKey(_ notification: Notification) {
    host?.setState(.windowActive(.init(active: false)))
  }

  /// Keeps the window reachable when its display shrinks or disappears.
  @objc private func screensChanged() {
    guard let window, !window.isZoomed else { return }
    let frame = ScreenRect(window.frame)
    let workArea = Screens.workArea(containing: frame)
    applyMinimumSize(workArea, to: window)
    let next = PanelGeometry.constrain(frame, to: workArea)
    if next != frame { window.setFrame(NSRect(next), display: true) }
  }

  private func applyMinimumSize(_ workArea: ScreenRect, to window: NSWindow) {
    let minimum = SettingsGeometry.minimumSize(in: workArea)
    window.minSize = NSSize(width: minimum.width, height: minimum.height)
  }
}
