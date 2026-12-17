import AICore
import AppKit

/// The non-interactive, top-aligned miniature of a live capture. AppKit gives
/// this view an ordinary bottom-left origin. Layout and progress count from
/// the top of the document, so both flip at the same fitted image edge.
final class LongScreenshotPreviewPicture: NSView {
  private let document = CALayer()
  private let viewport = CALayer()
  private let warning = CAShapeLayer()
  private var tiles: [CALayer] = []
  private var preview: LongScreenshotRender.Preview?
  private var progress = LongScreenshotProgress(height: 0, screens: 0)

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    document.cornerRadius = 4
    document.masksToBounds = true
    viewport.borderWidth = 1.5
    warning.lineWidth = 2
    warning.lineDashPattern = [3, 2]
    warning.fillColor = nil
    for item in [document, viewport, warning] { layer?.addSublayer(item) }
    updateColors()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    updateColors()
  }

  private func updateColors() {
    viewport.borderColor = NSColor.controlAccentColor.cgColor
    warning.strokeColor = LongScreenshotChromeCopy.attention.cgColor
  }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    needsLayout = true
  }

  override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    needsLayout = true
  }

  override func layout() {
    super.layout()
    show(progress, preview: preview, resized: true)
  }

  func show(
    _ next: LongScreenshotProgress, preview: LongScreenshotRender.Preview?, resized: Bool = false
  ) {
    let changed = self.preview !== preview
    guard changed || resized || progress.view != next.view || progress.lost != next.lost else {
      return
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    progress = next
    if changed {
      updateImages(preview?.tiles ?? [])
      self.preview = preview
    }
    guard let preview, !bounds.isEmpty else {
      document.isHidden = true
      viewport.isHidden = true
      warning.isHidden = true
      return
    }
    document.isHidden = false
    if changed || resized { fit(preview) }
    let rect = document.frame
    viewport.isHidden = next.view == nil
    if let view = next.view, next.height > 0 {
      let scale = rect.height / next.height
      let height = min(rect.height, max(4, (view.upperBound - view.lowerBound) * scale))
      let top = min(max(0, view.lowerBound * scale), rect.height - height)
      viewport.frame = CGRect(
        x: rect.minX, y: rect.maxY - top - height, width: rect.width, height: height)
    }
    warning.isHidden = next.lost == nil
    if let lost = next.lost {
      let y = lost == .down ? rect.minY + 1 : rect.maxY - 1
      let line = CGMutablePath()
      line.move(to: CGPoint(x: rect.minX, y: y))
      line.addLine(to: CGPoint(x: rect.maxX, y: y))
      warning.frame = bounds
      warning.path = line
    }
  }

  /// A growing chunk gets a new thumbnail. Reuse every unchanged layer and
  /// crop, including the first frame's fixed header, footer and side columns.
  private func updateImages(_ next: [LongScreenshotRender.Tile]) {
    while tiles.count > next.count { tiles.removeLast().removeFromSuperlayer() }
    let old = preview?.tiles ?? []
    for (index, tile) in next.enumerated() {
      if index == tiles.count {
        let part = CALayer()
        part.minificationFilter = .trilinear
        document.addSublayer(part)
        tiles.append(part)
      } else if old[index].image === tile.image, old[index].crop == tile.crop {
        continue
      }
      let full = CGRect(x: 0, y: 0, width: tile.image.width, height: tile.image.height)
      tiles[index].contents = tile.crop == full ? tile.image : tile.image.cropping(to: tile.crop)
    }
  }

  /// Round shared edges once in display pixels so adjacent chunks never
  /// leave hairline gaps, even when the document grows by a single row.
  private func fit(_ preview: LongScreenshotRender.Preview) {
    let width = CGFloat(preview.layout.width)
    let height = CGFloat(preview.layout.height)
    let scale = min(bounds.width / width, bounds.height / height)
    let backing = window?.backingScaleFactor ?? 1
    warning.contentsScale = backing
    func edge(_ value: CGFloat) -> CGFloat { (value * backing).rounded() / backing }
    let size = CGSize(
      width: max(1 / backing, edge(width * scale)), height: max(1 / backing, edge(height * scale)))
    document.frame = CGRect(
      x: edge((bounds.width - size.width) / 2), y: bounds.height - size.height,
      width: size.width, height: size.height)
    for (index, tile) in preview.tiles.enumerated() {
      let left = edge(tile.frame.minX * size.width / width)
      let right = edge(tile.frame.maxX * size.width / width)
      let top = edge(tile.frame.minY * size.height / height)
      let bottom = edge(tile.frame.maxY * size.height / height)
      let frame = CGRect(
        x: left, y: size.height - bottom, width: right - left, height: bottom - top)
      if tiles[index].frame != frame { tiles[index].frame = frame }
    }
  }
}
