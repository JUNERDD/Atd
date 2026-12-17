import AICore
import AppKit

/// The preview beside the selection while a long screenshot is captured: a glass panel
/// (``NativeMaterialView`` with the shell's glass surface, ``GlassSurface``, as the capture bars
/// have it, blending within the overlay's window) ``LongScreenshotChromeLayout/stripWidth`` wide,
/// with ``padding`` inside, holding the stitched image so far (``LongScreenshotPreviewContent``)
/// and a caption under it. The strip takes presses on it, so they never reach the overlay under
/// it, and it never moves while the page scrolls.
final class LongScreenshotPreviewStrip: NSView {
  static let padding: CGFloat = 6
  /// The panel's corners, the prototype's (`.lp-strip`), the preset's `rounded-xl`.
  static let cornerRadius: CGFloat = 14

  private let material = NativeMaterialView(.capsule(.withinWindow))
  /// The glass's content: the surface fill, rounded as the glass is, with the preview on it.
  private let surface = NSView()
  private let content = LongScreenshotPreviewContent()

  override init(frame: NSRect) {
    super.init(frame: frame)
    content.setAccessibilityElement(false)
    surface.addSubview(content)
    GlassSurface.attach(material, content: surface)
    addSubview(material.view)
    setAccessibilityElement(true)
    setAccessibilityRole(.image)
    applyStrings()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  /// Reads the copy in the current shell language.
  func applyStrings() {
    setAccessibilityLabel(LongScreenshotChromeCopy.text(.strip))
    content.applyStrings()
  }

  func show(_ progress: LongScreenshotProgress, preview: LongScreenshotRender.Preview?) {
    if let caption = content.show(progress, preview: preview) { setAccessibilityHelp(caption) }
  }

  /// Drops the preview image.
  func clear() {
    content.clear()
  }

  private var contentFrame: CGRect {
    CGRect(origin: .zero, size: bounds.size).insetBy(dx: Self.padding, dy: Self.padding)
  }

  override func layout() {
    super.layout()
    material.view.frame = bounds
    GlassSurface.shape(material, content: surface, cornerRadius: Self.cornerRadius)
    content.frame = contentFrame
  }

  // MARK: Presses

  /// The strip and nothing in it: a press anywhere on it is the strip's.
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  /// Taken here rather than passed up, so a press on the strip never reaches the overlay under it.
  override func mouseDown(with event: NSEvent) {}
  override func rightMouseDown(with event: NSEvent) {}

  override func resetCursorRects() {
    addCursorRect(bounds, cursor: PointerRole.passive.cursor)
  }
}

/// The picture updates through Core Animation. Only the caption uses AppKit
/// drawing, and a viewport-only change invalidates neither.
final class LongScreenshotPreviewContent: NSView {
  static let captionGap: CGFloat = 4
  static let captionHeight: CGFloat = 18
  private static let captionFont = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular)

  private var progress = LongScreenshotProgress(height: 0, screens: 0)
  private let picture = LongScreenshotPreviewPicture()
  private var caption = ""

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    picture.setAccessibilityElement(false)
    addSubview(picture)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    needsLayout = true
  }

  override func layout() {
    super.layout()
    picture.frame = Self.previewBox(in: bounds.size)
  }

  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  /// The image's box in content of `size`: all of it above the caption.
  static func previewBox(in size: CGSize) -> CGRect {
    CGRect(
      x: 0, y: 0, width: max(0, size.width),
      height: max(0, size.height - captionGap - captionHeight))
  }

  func applyStrings() {
    caption = ""
  }

  /// Only reformat and announce a caption when its displayed values change.
  func show(_ next: LongScreenshotProgress, preview: LongScreenshotRender.Preview?) -> String? {
    picture.show(next, preview: preview)
    let changed =
      caption.isEmpty || progress.height != next.height
      || progress.screens != next.screens || progress.lost != next.lost
    progress = next
    guard changed else { return nil }
    let value = LongScreenshotChromeCopy.caption(next)
    guard value != caption else { return nil }
    caption = value
    invalidateCaption()
    return caption
  }

  func clear() {
    picture.show(progress, preview: nil)
    caption = ""
    invalidateCaption()
  }

  private func invalidateCaption() {
    setNeedsDisplay(
      CGRect(
        x: 0, y: bounds.maxY - Self.captionHeight, width: bounds.width, height: Self.captionHeight))
  }

  override func draw(_ dirtyRect: NSRect) {
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = .center
    paragraph.lineBreakMode = .byTruncatingTail
    let font = Self.captionFont
    let height = ceil(font.ascender - font.descender + font.leading)
    let line = CGRect(
      x: 0, y: bounds.maxY - Self.captionHeight + (Self.captionHeight - height) / 2,
      width: bounds.width, height: height)
    let color =
      progress.lost == nil ? NSColor.secondaryLabelColor : LongScreenshotChromeCopy.attention
    NSAttributedString(
      string: caption,
      attributes: [.font: font, .foregroundColor: color, .paragraphStyle: paragraph]
    ).draw(in: line)
  }
}
