import AICore
import AppKit
import WebKit

/// The web view owns focus, activation and the menu's geometry. Paint just the translucent
/// pointer highlight locally so a rapid sweep doesn't wait for WebKit's next two frames.
final class MenuHoverView: NSView {
  private typealias Row = WindowMenuHoverPost.Menu.Row
  private let fill = CALayer()
  private weak var webView: WKWebView?
  private var tracking: NSTrackingArea?
  private var rows: [Row] = []

  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func show(_ menu: WindowMenuHoverPost.Menu?, over view: WKWebView) {
    clear()
    guard let menu, let host = view.superview, let window = view.window else { return }
    let size = view.bounds.size
    let zoom = view.pageZoom
    guard
      menu.rows.allSatisfy({ row in
        (row.x + row.width) * zoom <= size.width && (row.y + row.height) * zoom <= size.height
          && row.above <= row.height && row.below <= row.height
      })
    else { return }
    webView = view
    rows = menu.rows
    frame = view.frame
    wantsLayer = true
    host.addSubview(self, positioned: .above, relativeTo: view)
    layer?.addSublayer(fill)
    fill.backgroundColor =
      NSColor(
        srgbRed: CGFloat(menu.red) / 255, green: CGFloat(menu.green) / 255,
        blue: CGFloat(menu.blue) / 255, alpha: menu.alpha
      ).cgColor

    let area = NSTrackingArea(
      rect: .zero, options: [.activeAlways, .inVisibleRect, .mouseMoved, .mouseEnteredAndExited],
      owner: self, userInfo: nil)
    view.addTrackingArea(area)
    tracking = area
    update(at: window.mouseLocationOutsideOfEventStream)
  }

  func clear() {
    guard let tracking else { return }
    webView?.removeTrackingArea(tracking)
    self.tracking = nil
    webView = nil
    rows = []
    fill.removeFromSuperlayer()
    removeFromSuperview()
  }

  override func mouseEntered(with event: NSEvent) { update(at: event.locationInWindow) }
  override func mouseMoved(with event: NSEvent) { update(at: event.locationInWindow) }
  override func mouseExited(with event: NSEvent) { drawHighlight(nil) }

  private func update(at point: CGPoint) {
    guard let webView else { return }
    let local = convert(point, from: nil)
    let x = local.x / webView.pageZoom
    let y = local.y / webView.pageZoom
    drawHighlight(
      rows.first { row in
        x >= row.x && x < row.x + row.width && y >= row.y - row.above
          && y < row.y + row.height + row.below
      })
  }

  private func drawHighlight(_ row: Row?) {
    let scale = webView?.pageZoom ?? 1
    let rect =
      row.map {
        CGRect(x: $0.x * scale, y: $0.y * scale, width: $0.width * scale, height: $0.height * scale)
      } ?? .zero
    let radius = min((row?.radius ?? 0) * scale, min(rect.width, rect.height) / 2)
    guard fill.frame != rect || fill.cornerRadius != radius else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fill.frame = rect
    fill.cornerRadius = radius
    CATransaction.commit()
  }
}
