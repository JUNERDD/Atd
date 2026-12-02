import AICore
import AppKit

/// One user-app host's window, titled with the app's name or the surface's title, in the material
/// its content asks for (``UserAppRuntime/Surface``):
/// - glass: the settings window's layout on the computer-use monitor's glass. The window glass,
///   pinned to the page's color scheme (``UserAppGlass``), owns the clipping, edge, shadow and
///   desktop blur; the transparent 52pt unified title bar (``UnifiedTitleBar``) lies over the
///   page, which paints the fill and lays its first row out on the bar. The content view is the
///   whole window, so the app's size includes that row. No full screen: glass over a full-screen
///   Space has nothing behind it.
/// - opaque: a standard titled, resizable, opaque window; the page paints its own surface below
///   the native title bar.
///
/// A plugin's `panel` surface is a nonactivating floating panel (``PluginSurfacePanel``) in the
/// same material instead of a foreground window. Its frame is remembered per key
/// (``UserAppSurfaceKey/storageKey``) and kept inside the current work area. Closing releases the
/// window and its web view.
final class UserAppWindowController: NSObject, NSWindowDelegate {
  let host: UserAppHost
  private let window: NSWindow
  /// The window when it is a plugin's panel.
  private let panel: PluginSurfacePanel?
  private let storage: UserAppStorage
  /// A glass window's background; nil for an opaque one.
  private var glassBackground: UserAppGlass?
  /// Runs once the window closed and its web view is down.
  var onClose: ((_ key: UserAppSurfaceKey) -> Void)?

  init(host: UserAppHost, storage: UserAppStorage) {
    self.host = host
    self.storage = storage
    let content = host.runtime
    let glass = host.material == .glass
    let remembered = storage.frame(key: host.key.storageKey)
    // The size is the content size: below an opaque window's title bar, which comes on top, or
    // the whole glass window. A remembered frame is the whole window.
    let workArea =
      remembered.map { Screens.workArea(containing: $0) } ?? Screens.workAreaUnderCursor()
    let contentRect =
      remembered == nil
      ? NSRect(UserAppGeometry.frame(remembered: nil, window: content.window, in: workArea))
      : .zero
    if content.isPanel {
      let panel = PluginSurfacePanel(contentRect: contentRect, glass: glass)
      self.panel = panel
      window = panel
    } else {
      var style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
      if glass { style.insert(.fullSizeContentView) }
      panel = nil
      window = ShellForegroundWindow(
        contentRect: contentRect, styleMask: style, backing: .buffered, defer: false)
    }
    let frame =
      remembered.map { UserAppGeometry.frame(remembered: $0, window: content.window, in: workArea) }
      ?? PanelGeometry.constrain(ScreenRect(window.frame), to: workArea)
    window.setFrame(NSRect(frame), display: false)
    super.init()
    window.title = content.name
    window.isReleasedWhenClosed = false
    window.tabbingMode = .disallowed
    if glass {
      UnifiedTitleBar.apply(to: window, identifier: "userApp.titleBar")
      window.isOpaque = false
      window.backgroundColor = .clear
      window.hasShadow = true
      if panel == nil { window.collectionBehavior = [.fullScreenNone] }
      let background = UserAppGlass(content: host.container)
      host.onColorScheme = { [weak background] dark in background?.pin(dark: dark) }
      window.contentView = background.view
      glassBackground = background
    } else {
      window.contentView = host.container
    }
    window.delegate = self
    applyMinimumSize()
    NotificationCenter.default.addObserver(
      self, selector: #selector(screensChanged),
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
  }

  var isKey: Bool { window.isKeyWindow }

  /// A window comes forward with Atd active; a panel orders in over the frontmost app.
  func show() {
    if let panel { return panel.present() }
    NSApp.activate()
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
  }

  /// Newer content: the title follows the name, the page reloads on new files.
  func update(_ content: UserAppContent) {
    window.title = content.name
    host.update(content)
    applyMinimumSize()
  }

  /// `steppingAside: false` when another window of the same key replaces this one; a panel always
  /// gives its keyboard back (``PluginSurfacePanel/close()``).
  func close(steppingAside: Bool = true) {
    (window as? ShellForegroundWindow)?.stepsAsideOnClose = steppingAside
    window.close()
  }

  func windowWillClose(_ notification: Notification) {
    remember()
    NotificationCenter.default.removeObserver(self)
    host.close()
    window.contentView = nil
    window.delegate = nil
    onClose?(host.key)
  }

  func windowDidBecomeKey(_ notification: Notification) { host.setWindowActive(true) }

  func windowDidResignKey(_ notification: Notification) { host.setWindowActive(false) }

  func windowDidMove(_ notification: Notification) { remember() }

  func windowDidEndLiveResize(_ notification: Notification) { remember() }

  private func remember() {
    guard !window.isZoomed, !window.styleMask.contains(.fullScreen) else { return }
    storage.rememberFrame(ScreenRect(window.frame), key: host.key.storageKey)
  }

  /// The minimum content size, never larger than the work area.
  private func applyMinimumSize() {
    let workArea = Screens.workArea(containing: ScreenRect(window.frame))
    let minimum = UserAppGeometry.minimumSize(host.runtime.window, in: workArea)
    window.contentMinSize = NSSize(width: minimum.width, height: minimum.height)
  }

  /// Keeps the window reachable when its display shrinks or disappears.
  @objc private func screensChanged() {
    guard !window.isZoomed, !window.styleMask.contains(.fullScreen) else { return }
    let frame = ScreenRect(window.frame)
    let next = PanelGeometry.constrain(frame, to: Screens.workArea(containing: frame))
    if next != frame { window.setFrame(NSRect(next), display: true) }
    applyMinimumSize()
  }
}
