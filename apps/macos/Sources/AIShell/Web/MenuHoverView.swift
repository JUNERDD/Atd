import AICore
import AppKit
import WebKit

/// The web view owns focus, activation and geometry. Paint the translucent highlights
/// locally so a rapid sweep doesn't wait for WebKit's next two frames.
final class MenuHoverView: NSView {
  private typealias Row = WindowMenuHoverPost.Menu.Row
  private final class Wash {
    let layer = CALayer()
    var tint: Row.Tint?
    var mask: Row.Mask?
  }
  private let hover = Wash()
  private let selection = Wash()
  private let trigger = Wash()
  private weak var webView: ShellWebView?
  private var tracking: NSTrackingArea?
  private var rows: [Row] = []
  private var pointedRow: Row?
  private weak var previousPress: NSEvent?
  private var pointer: MiniPanelPointer?
  private let windowHit = FloatingWindowHitTest()
  private var ownsCursor = false
  private var defaultTint: Row.Tint?

  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func show(_ menu: WindowMenuHoverPost.Menu?, over view: ShellWebView, clipboard: Bool) {
    guard let menu, let host = view.superview, let window = view.window else { return clear() }
    let size = view.bounds.size
    let zoom = view.pageZoom
    guard
      menu.rows.allSatisfy({ row in
        guard (row.x + row.width) * zoom <= size.width, (row.y + row.height) * zoom <= size.height,
          row.above <= row.height, row.below <= row.height
        else { return false }
        guard let mask = row.mask else { return true }
        return clipboard && (mask.cropTop + mask.cropBottom) * zoom <= size.height
          && zip(mask.stops, mask.stops.dropFirst()).allSatisfy { $0.at < $1.at }
          && mask.cutouts.allSatisfy {
            ($0.x + $0.width) * zoom <= size.width && ($0.y + $0.height) * zoom <= size.height
          }
      })
    else { return clear() }
    if webView !== view || !clipboard { clear() }
    rows = menu.rows.filter { $0.passive != true }
    frame = view.frame
    if webView == nil {
      webView = view
      wantsLayer = true
      host.addSubview(self, positioned: .above, relativeTo: view)
      layer?.addSublayer(hover.layer)
      if clipboard {
        layer?.addSublayer(selection.layer)
        layer?.addSublayer(trigger.layer)
      }
    }
    defaultTint = .init(red: menu.red, green: menu.green, blue: menu.blue, alpha: menu.alpha)
    if clipboard {
      // Replace hover with selection or the open trigger in one commit. Waiting
      // for WebKit to paint either replacement can leave a blank or doubled frame.
      CATransaction.begin()
      defer { CATransaction.commit() }
      draw(menu.rows.first { $0.selected == true }, on: selection)
      draw(rows.first { $0.expanded == true }, on: trigger)
      followPointer(in: view)
      return
    }
    let area = NSTrackingArea(
      rect: .zero, options: [.activeAlways, .inVisibleRect, .mouseMoved, .mouseEnteredAndExited],
      owner: self, userInfo: nil)
    view.addTrackingArea(area)
    tracking = area
    draw(rowAtWindowPoint(window.mouseLocationOutsideOfEventStream), on: hover)
  }

  func clear() {
    pointer?.stop()
    pointer = nil
    releaseCursor()
    if let tracking { webView?.removeTrackingArea(tracking) }
    self.tracking = nil
    webView = nil
    rows = []
    pointedRow = nil
    previousPress = nil
    hover.layer.removeFromSuperlayer()
    selection.layer.removeFromSuperlayer()
    trigger.layer.removeFromSuperlayer()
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
    let press = webView?.lastMouseDown
    if buttons == 0 {
      previousPress = press
      return true
    }
    guard buttons == 1 else { return false }
    // The display clock can see the button go down before AppKit dispatches
    // mouseDown. Until then, keep only the existing target, never the last click.
    if press === previousPress { return pointedRow == candidate }
    guard let press, press.window === window else { return false }
    return rowAtWindowPoint(press.locationInWindow) == candidate
  }

  private func updatePointer(at point: CGPoint) {
    guard let local = localPoint(point), let row = row(at: local), allowsHighlight(row),
      windowHit.window(at: point) == window?.windowNumber
    else {
      pointedRow = nil
      draw(nil, on: hover)
      releaseCursor()
      return
    }
    pointedRow = row
    draw(row.selected == true || row.expanded == true ? nil : row, on: hover)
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
    draw(rowAtWindowPoint(event.locationInWindow), on: hover)
  }
  override func mouseMoved(with event: NSEvent) {
    draw(rowAtWindowPoint(event.locationInWindow), on: hover)
  }
  override func mouseExited(with event: NSEvent) { draw(nil, on: hover) }

  private func rowAtWindowPoint(_ point: CGPoint) -> Row? {
    guard let webView else { return nil }
    let local = convert(point, from: nil)
    return row(at: CGPoint(x: local.x / webView.pageZoom, y: local.y / webView.pageZoom))
  }

  private func row(at point: CGPoint) -> Row? {
    rows.first { row in
      point.x >= row.x && point.x < row.x + row.width && point.y >= row.y - row.above
        && point.y < row.y + row.height + row.below
        && row.mask?.cutouts.contains(where: {
          CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height).contains(point)
        }) != true
    }
  }

  private func draw(_ row: Row?, on wash: Wash) {
    let fill = wash.layer
    let scale = webView?.pageZoom ?? 1
    let mask = row?.mask
    let top = (mask?.cropTop ?? 0) * scale
    let bottom = (mask?.cropBottom ?? 0) * scale
    let rect =
      row.map {
        CGRect(
          x: $0.x * scale, y: $0.y * scale - top, width: $0.width * scale,
          height: $0.height * scale + top + bottom)
      } ?? .zero
    let radius = min((row?.radius ?? 0) * scale, min(rect.width, rect.height) / 2)
    let tint = row?.tint ?? defaultTint
    guard
      fill.frame != rect || fill.cornerRadius != radius || tint != wash.tint || mask != wash.mask
    else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if let tint, tint != wash.tint {
      fill.backgroundColor =
        NSColor(
          srgbRed: CGFloat(tint.red) / 255, green: CGFloat(tint.green) / 255,
          blue: CGFloat(tint.blue) / 255, alpha: tint.alpha
        ).cgColor
      wash.tint = tint
    }
    fill.frame = rect
    fill.cornerRadius = radius
    wash.mask = mask
    fill.mask = mask.map { clippedMask($0, in: rect, scale: scale) }
    CATransaction.commit()
  }

  // Clip the original rounded shape instead of rounding the viewport cut. The
  // same layer moves between faded and solid rows, so no former hover can linger.
  private func clippedMask(_ mask: Row.Mask, in rect: CGRect, scale: CGFloat) -> CALayer {
    let fade = CAGradientLayer()
    fade.frame = CGRect(
      x: 0, y: mask.cropTop * scale, width: rect.width,
      height: rect.height - (mask.cropTop + mask.cropBottom) * scale)
    fade.locations = mask.stops.map { NSNumber(value: $0.at) }
    fade.colors = mask.stops.map { CGColor(gray: 0, alpha: $0.alpha) }
    if !mask.cutouts.isEmpty {
      let path = CGMutablePath()
      path.addRect(fade.bounds)
      for control in mask.cutouts {
        let box = CGRect(
          x: control.x * scale - rect.minX, y: control.y * scale - rect.minY - fade.frame.minY,
          width: control.width * scale, height: control.height * scale)
        let radius = min(control.radius * scale, min(box.width, box.height) / 2)
        path.addRoundedRect(in: box, cornerWidth: radius, cornerHeight: radius)
      }
      let shape = CAShapeLayer()
      shape.frame = fade.bounds
      shape.path = path
      shape.fillRule = .evenOdd
      fade.mask = shape
    }
    return fade
  }
}
