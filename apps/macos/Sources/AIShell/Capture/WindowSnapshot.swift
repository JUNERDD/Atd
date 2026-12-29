import AICore
import AppKit
import CoreGraphics

/// The windows on screen when a capture starts, front to back, taken before any overlay
/// appears: element detection decides from it which app is under a point, because hit-testing
/// the live screen would answer with the overlay. The screen-context attachment names the app
/// and window under the selection from the same snapshot.
nonisolated struct WindowSnapshot: Sendable {
  /// One window, with what the screen-context attachment says about it.
  struct Entry: Sendable {
    let window: CaptureWindow
    /// `kCGWindowName`; readable with the Screen Recording grant a capture already has.
    let title: String?
    /// `kCGWindowOwnerName`, the fallback when the app is gone by the time it is described.
    let ownerName: String?
  }

  /// The smallest side a window needs to be offered; thinner ones are shadows and separators.
  private static let minimumSide: CGFloat = 5

  let entries: [Entry]
  private(set) var keptAtdWindows: Set<Int> = []

  var windows: [CaptureWindow] { entries.map(\.window) }

  /// Keep only windows visible before the first overlay. Mouse-transparent effects like the
  /// computer pointer stay out of both the screenshot and window targeting.
  @MainActor static func forScreenshot(hideAtd: Bool) -> WindowSnapshot {
    guard !hideAtd else { return take() }
    let kept = Set(
      NSApp.windows.filter { $0.isVisible && $0.alphaValue > 0 && !$0.ignoresMouseEvents }
        .map(\.windowNumber))
    return take(keeping: kept)
  }

  /// On-screen windows from the normal level up to open menus, omitting the desktop and
  /// screen overlays. Atd windows participate only when kept in the frozen image.
  static func take(through window: CGWindowID? = nil, keeping kept: Set<Int> = []) -> WindowSnapshot
  {
    // Revalidating a scroll target needs every occluder, but nothing
    // behind the target. Include it only while it is still on screen.
    let options: CGWindowListOption =
      window == nil
      ? [.optionOnScreenOnly, .excludeDesktopElements]
      : [.optionOnScreenAboveWindow, .optionIncludingWindow, .excludeDesktopElements]
    guard
      let infos = CGWindowListCopyWindowInfo(options, window ?? kCGNullWindowID) as? [[String: Any]]
    else { return WindowSnapshot(entries: [], keptAtdWindows: kept) }
    let displays = activeDisplayBounds()
    let ownPID = ProcessInfo.processInfo.processIdentifier
    let highest = Int(CGWindowLevelForKey(.popUpMenuWindow))
    let dock = Int(CGWindowLevelForKey(.dockWindow))
    return WindowSnapshot(
      entries: infos.compactMap { info -> Entry? in
        guard
          window == nil || (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue == true,
          let number = info[kCGWindowNumber as String] as? NSNumber,
          let pid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
          pid != ownPID || kept.contains(number.intValue),
          let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue,
          (0...highest).contains(layer), layer != dock,
          (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1 > 0,
          let bounds = info[kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation: bounds),
          min(frame.width, frame.height) >= minimumSide,
          pid == ownPID || !isScreenOverlay(frame, pid: pid, displays: displays)
        else { return nil }
        return Entry(
          window: CaptureWindow(
            windowID: number.uint32Value, pid: pid, quartzFrame: frame, layer: layer),
          title: info[kCGWindowName as String] as? String,
          ownerName: info[kCGWindowOwnerName as String] as? String)
      }, keptAtdWindows: kept)
  }

  /// Whether a window of `frame` (Quartz) owned by `pid` is a see-through overlay of a whole
  /// display: one that covers a display exactly and belongs to a background agent (an app
  /// without a Dock icon), such as Notification Center's while a banner shows. It draws little
  /// of itself and lets the pointer through, so it is never the window a point lies over, but
  /// as the frontmost it would hide every window under it from element detection.
  private static func isScreenOverlay(_ frame: CGRect, pid: pid_t, displays: [CGRect]) -> Bool {
    let coversDisplay = displays.contains { display in
      abs(frame.minX - display.minX) < 1 && abs(frame.minY - display.minY) < 1
        && abs(frame.width - display.width) < 1 && abs(frame.height - display.height) < 1
    }
    guard coversDisplay, let app = NSRunningApplication(processIdentifier: pid) else {
      return false
    }
    return app.activationPolicy != .regular
  }

  /// Every active display's bounds in Quartz points.
  private static func activeDisplayBounds() -> [CGRect] {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
    return ids.prefix(Int(count)).map(CGDisplayBounds)
  }

  /// The app and window frontmost at `point` (Quartz): the app's localized name and the
  /// window's title, each nil when unknown.
  @MainActor func describe(at point: CGPoint) -> (app: String?, window: String?) {
    guard let entry = frontmost(at: point) else { return (nil, nil) }
    let app = NSRunningApplication(processIdentifier: entry.window.pid)?.localizedName
    return (app ?? entry.ownerName, entry.title)
  }

  /// The process of the window frontmost at `point` (Quartz), nil when none is there.
  func pid(at point: CGPoint) -> pid_t? { frontmost(at: point)?.window.pid }

  /// Frontmost captured window at `point` (Quartz), nil when none is there.
  func window(at point: CGPoint) -> CaptureWindow? { frontmost(at: point)?.window }

  /// Bounds of the window frontmost at `point` (Quartz), nil when none is there.
  func windowFrame(at point: CGPoint) -> CGRect? { frontmost(at: point)?.window.quartzFrame }

  /// What a recording of `rect` (Quartz) shows: the frontmost window whose frame it is, to the
  /// point, when it is exactly one, and the app of that window, else of the window frontmost at
  /// its centre; each nil when unknown.
  @MainActor func subject(of rect: CGRect) -> (
    windowID: CGWindowID?, app: String?, bundleID: String?
  ) {
    // A selection can switch from screenshot to recording. The video still excludes Atd.
    let ownPID = ProcessInfo.processInfo.processIdentifier
    let recorded = WindowSnapshot(entries: entries.filter { $0.window.pid != ownPID })
    let exact = recorded.entries.first { entry in
      let frame = entry.window.quartzFrame
      return abs(frame.minX - rect.minX) < 1 && abs(frame.minY - rect.minY) < 1
        && abs(frame.width - rect.width) < 1 && abs(frame.height - rect.height) < 1
    }
    guard let entry = exact ?? recorded.frontmost(at: CGPoint(x: rect.midX, y: rect.midY)) else {
      return (nil, nil, nil)
    }
    let app = NSRunningApplication(processIdentifier: entry.window.pid)
    return (exact?.window.windowID, app?.localizedName ?? entry.ownerName, app?.bundleIdentifier)
  }

  /// Recheck the target and its occluders at the handoff to live pixels.
  /// A stale snapshot cannot extend capture into a different window.
  func liveColumn(
    around selection: CGRect, in window: CaptureWindow?, on display: CGRect
  ) -> CGRect? {
    guard let window, window.layer == 0 else { return nil }
    let current = Self.take(through: window.windowID, keeping: keptAtdWindows)
    let center = CGPoint(x: selection.midX, y: selection.midY)
    guard let visible = current.window(at: center), visible == window else { return nil }
    return current.visibleColumn(around: selection, in: visible, on: display)
  }

  /// Without a known scroll area, measure only the unobstructed strip of
  /// the same normal window directly above and below the selected columns.
  /// A selection spanning multiple windows has no such safe extension.
  func visibleColumn(
    around selection: CGRect, in window: CaptureWindow?, on display: CGRect
  ) -> CGRect? {
    guard let window, window.layer == 0, window.quartzFrame.contains(selection),
      let index = entries.firstIndex(where: { $0.window.windowID == window.windowID })
    else { return nil }
    let bounds = display.intersection(window.quartzFrame)
    guard bounds.contains(selection) else { return nil }
    var top = bounds.minY
    var bottom = bounds.maxY
    for entry in entries[..<index] {
      let cover = entry.window.quartzFrame
      guard cover.minX < selection.maxX, cover.maxX > selection.minX else { continue }
      if cover.maxY <= selection.minY {
        top = max(top, cover.maxY)
      } else if cover.minY >= selection.maxY {
        bottom = min(bottom, cover.minY)
      } else {
        return nil
      }
    }
    guard bottom - top > selection.height else { return nil }
    return CGRect(
      x: selection.minX - display.minX, y: top - display.minY,
      width: selection.width, height: bottom - top)
  }

  private func frontmost(at point: CGPoint) -> Entry? {
    let windows = entries.map {
      ElementChain.Window(id: $0.window.windowID, pid: $0.window.pid, frame: $0.window.quartzFrame)
    }
    guard let hit = ElementChain.topmostWindow(at: point, in: windows) else { return nil }
    return entries.first { $0.window.windowID == hit.id }
  }
}
