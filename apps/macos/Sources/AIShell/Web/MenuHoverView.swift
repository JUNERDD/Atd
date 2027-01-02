import AICore
import AppKit
import WebKit

/// The web view owns focus, activation and the menu's geometry. Paint just the translucent
/// pointer highlight locally so a rapid sweep doesn't wait for WebKit's next two frames.
final class MenuHoverView: NSView {
  private typealias Row = WindowMenuHoverPost.Menu.Row
  private let fill = CALayer()
  private weak var webView: ShellWebView?
  private var tracking: NSTrackingArea?
  private var rows: [Row] = []
  private var pointer: MiniPanelPointer?
  private let windowHit = FloatingWindowHitTest()
  private var ownsCursor = false
  private var defaultTint: Row.Tint?
  private var paintedTint: Row.Tint?

  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func show(_ menu: WindowMenuHoverPost.Menu?, over view: ShellWebView, clipboard: Bool) {
    guard let menu, let host = view.superview, let window = view.window else { return clear() }
    let size = view.bounds.size
    let zoom = view.pageZoom
    guard
      menu.rows.allSatisfy({ row in
        (row.x + row.width) * zoom <= size.width && (row.y + row.height) * zoom <= size.height
          && row.above <= row.height && row.below <= row.height
      })
    else { return clear() }
    if webView !== view || !clipboard { clear() }
    rows = menu.rows
    frame = view.frame
    if webView == nil {
      webView = view
      wantsLayer = true
      host.addSubview(self, positioned: .above, relativeTo: view)
      layer?.addSublayer(fill)
    }
    defaultTint = .init(red: menu.red, green: menu.green, blue: menu.blue, alpha: menu.alpha)
    if clipboard {
      followPointer(in: view)
      return
    }
    let area = NSTrackingArea(
      rect: .zero, options: [.activeAlways, .inVisibleRect, .mouseMoved, .mouseEnteredAndExited],
      owner: self, userInfo: nil)
    view.addTrackingArea(area)
    tracking = area
    drawHighlight(rowAtWindowPoint(window.mouseLocationOutsideOfEventStream))
  }

  func clear() {
    pointer?.stop()
    pointer = nil
    releaseCursor()
    if let tracking { webView?.removeTrackingArea(tracking) }
    self.tracking = nil
    webView = nil
    rows = []
    fill.removeFromSuperlayer()
    removeFromSuperview()
  }

  // A nonactivating panel can miss tracking-area events entirely. Share the
  // floating panels' move and display clock across the list, controls and menu portals.
  private func followPointer(in view: WKWebView) {
    if pointer == nil {
      let clock = MiniPanelPointer()
      clock.onMove = { [weak self] point, _ in self?.updatePointer(at: point) }
      clock.onFrame = { [weak self] _, _ in self?.updatePointer(at: NSEvent.mouseLocation) }
      clock.isNear = { [weak self] point in
        guard let self, let local = localPoint(point) else { return false }
        return rows.contains { row in
          CGRect(x: row.x, y: row.y, width: row.width, height: row.height)
            .insetBy(dx: -24, dy: -24).contains(local)
        }
      }
      pointer = clock
      clock.start(in: view)
    }
    pointer?.wake()
    updatePointer(at: NSEvent.mouseLocation)
  }

  private func localPoint(_ point: CGPoint) -> CGPoint? {
    guard let window, let webView, window.isVisible, window.frame.contains(point) else {
      return nil
    }
    let local = convert(window.convertPoint(fromScreen: point), from: nil)
    guard visibleRect.contains(local) else { return nil }
    return CGPoint(x: local.x / webView.pageZoom, y: local.y / webView.pageZoom)
  }

  // WebKit omits its hover fill while we own it. Keep it through a primary
  // press on this control, never on a different row crossed during a drag.
  private func allowsHighlight(_ candidate: Row) -> Bool {
    let buttons = NSEvent.pressedMouseButtons
    if buttons == 0 { return true }
    guard buttons == 1, let press = webView?.lastMouseDown, press.window === window else {
      return false
    }
    return rowAtWindowPoint(press.locationInWindow) == candidate
  }

  private func updatePointer(at point: CGPoint) {
    guard let local = localPoint(point), let row = row(at: local), allowsHighlight(row),
      windowHit.window(at: point) == window?.windowNumber
    else {
      drawHighlight(nil)
      releaseCursor()
      return
    }
    drawHighlight(row.selected == true ? nil : row)
    // WebKit can reset the cursor after the local mouse event has been dispatched.
    ownsCursor = true
    PointerRole.action.cursor.set()
  }

  private func releaseCursor() {
    guard ownsCursor else { return }
    ownsCursor = false
    windowHit.releaseCursor(from: window)
  }

  override func mouseEntered(with event: NSEvent) {
    drawHighlight(rowAtWindowPoint(event.locationInWindow))
  }
  override func mouseMoved(with event: NSEvent) {
    drawHighlight(rowAtWindowPoint(event.locationInWindow))
  }
  override func mouseExited(with event: NSEvent) { drawHighlight(nil) }

  private func rowAtWindowPoint(_ point: CGPoint) -> Row? {
    guard let webView else { return nil }
    let local = convert(point, from: nil)
    return row(at: CGPoint(x: local.x / webView.pageZoom, y: local.y / webView.pageZoom))
  }

  private func row(at point: CGPoint) -> Row? {
    rows.first { row in
      point.x >= row.x && point.x < row.x + row.width && point.y >= row.y - row.above
        && point.y < row.y + row.height + row.below
    }
  }

  private func drawHighlight(_ row: Row?) {
    let scale = webView?.pageZoom ?? 1
    let rect =
      row.map {
        CGRect(x: $0.x * scale, y: $0.y * scale, width: $0.width * scale, height: $0.height * scale)
      } ?? .zero
    let radius = min((row?.radius ?? 0) * scale, min(rect.width, rect.height) / 2)
    let tint = row?.tint ?? defaultTint
    guard fill.frame != rect || fill.cornerRadius != radius || tint != paintedTint else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if let tint, tint != paintedTint {
      fill.backgroundColor =
        NSColor(
          srgbRed: CGFloat(tint.red) / 255, green: CGFloat(tint.green) / 255,
          blue: CGFloat(tint.blue) / 255, alpha: tint.alpha
        ).cgColor
      paintedTint = tint
    }
    fill.frame = rect
    fill.cornerRadius = radius
    CATransaction.commit()
  }
}
