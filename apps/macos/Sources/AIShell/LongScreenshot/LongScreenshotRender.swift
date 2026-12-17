import AICore
import CoreGraphics
import Foundation

/// Draws a long screenshot's ``LongScreenshotLayout``: at the display's own pixels when it
/// finishes (scaled down uniformly to at most ``LongScreenshotExportRules/maxPixelWidth`` wide,
/// which bounds its memory near four bytes for each of ``LongScreenshotExportRules/maxPixels``),
/// and as small reusable tiles for the preview strip.
nonisolated enum LongScreenshotRender {
  /// What a finished capture hands over to be put together: every pixel it kept, moved out of
  /// the engine so nothing stays behind it.
  struct Parts: Sendable {
    let layout: LongScreenshotLayout
    let first: LongScreenshotRows
    let head: LongScreenshotRows?
    let tail: LongScreenshotRows?
    let strips: [LongScreenshotStrips.Chunk]
    let space: CGColorSpace
  }

  /// Images of every source at one resolution: `scale` source pixels per image pixel.
  private struct Sources {
    var scale: CGFloat
    var first: CGImage?
    var head: CGImage?
    var tail: CGImage?
    /// The strips' chunks: their document rows, and their image, made when drawn.
    var strips: [(range: Range<Int>, image: () -> CGImage?)]
  }

  /// A finished image and its pixels per point.
  struct Composed: Sendable {
    let image: CGImage
    let scale: CGFloat
  }

  /// The finished image, off the main actor: the layout's pixels (`pointScale` per point), or,
  /// when it is wider than ``LongScreenshotExportRules/maxPixelWidth``, all of it scaled down
  /// uniformly to that width (with its scale reduced alike, so every size read from it stays
  /// consistent). Nil when its bitmap cannot be allocated or made into an image, so a failure
  /// reaches the caller instead of trapping. Chunks are decompressed one at a time while drawing.
  @concurrent
  static func compose(_ parts: Parts, pointScale: CGFloat) async -> Composed? {
    let layout = parts.layout
    guard layout.width > 0, layout.height > 0 else { return nil }
    let factor = min(1, CGFloat(LongScreenshotExportRules.maxPixelWidth) / CGFloat(layout.width))
    let width = factor < 1 ? LongScreenshotExportRules.maxPixelWidth : layout.width
    let height = max(1, Int((CGFloat(layout.height) * factor).rounded()))
    guard
      let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: parts.space, bitmapInfo: LongScreenshotRows.bitmapInfo.rawValue)
    else { return nil }
    // Unscaled pieces are copied pixel for pixel; scaled ones get the best resampling.
    context.interpolationQuality = factor < 1 ? .high : .none
    let rowWidth = parts.first.width
    let space = parts.space
    let sources = Sources(
      scale: 1, first: parts.first.image(in: space), head: parts.head?.image(in: space),
      tail: parts.tail?.image(in: space),
      strips: parts.strips.map { chunk in
        (chunk.range, { LongScreenshotStrips.pixels(of: chunk, width: rowWidth)?.image(in: space) })
      })
    // At fractional scales each destination pixel takes the piece its centre
    // falls in. Adjacent pieces must never blend with an empty bitmap.
    context.setShouldAntialias(false)
    let scale = CGFloat(height) / CGFloat(layout.height)
    let complete = visit(layout, from: sources) { tile in
      guard let part = tile.image.cropping(to: tile.crop) else { return false }
      let rect = tile.frame
      context.draw(
        part,
        in: CGRect(
          x: rect.minX * scale, y: CGFloat(height) - rect.maxY * scale,
          width: rect.width * scale, height: rect.height * scale))
      return true
    }
    guard complete, let image = context.makeImage() else { return nil }
    return Composed(
      image: image, scale: pointScale * CGFloat(width) / CGFloat(layout.width))
  }

  /// Both consumers use top-down document pixels. A tile references only its
  /// source image. Prepared tiles retain only thumbnail pixels.
  struct Tile: Sendable {
    let image: CGImage
    let crop: CGRect
    let frame: CGRect
  }

  /// A new snapshot is needed only when the kept pixels or their layout change.
  /// Scrolling over already captured content reuses the same object.
  final class Preview: Sendable {
    let layout: LongScreenshotLayout
    let revision: Int
    private let raster: LongScreenshotRaster<[Tile]>
    var tiles: [Tile] { raster.value }

    init(
      layout: LongScreenshotLayout, revision: Int, scale: CGFloat,
      first: LongScreenshotThumbnails.Image?, head: LongScreenshotThumbnails.Image?,
      tail: LongScreenshotThumbnails.Image?, strips: LongScreenshotStrips?
    ) {
      self.layout = layout
      self.revision = revision
      let pieces = (strips?.chunks ?? []).map { ($0.range, $0.thumbnail) }
      raster = LongScreenshotRaster {
        let sources = Sources(
          scale: scale, first: first?.value, head: head?.value, tail: tail?.value,
          strips: pieces.map { range, thumbnail in (range, { thumbnail.value }) })
        var tiles: [Tile] = []
        tiles.reserveCapacity(sources.strips.count + layout.pieces.count)
        let complete = visit(layout, from: sources) {
          tiles.append($0)
          return true
        }
        return complete ? tiles : []
      }
    }

    @concurrent
    func prepare() async -> Bool {
      !tiles.isEmpty
    }
  }

  /// Resolve crops and stretched edges identically for the live strip and
  /// export. The latter consumes one decompressed chunk at a time.
  private static func visit(
    _ layout: LongScreenshotLayout, from sources: Sources, draw: (Tile) -> Bool
  ) -> Bool {
    func place(_ image: CGImage?, rows: Range<Int>, top: Int, tall: Int, columns: Range<Int>)
      -> Bool
    {
      guard let image,
        let crop = cropRect(image, rows: rows, columns: columns, scale: sources.scale)
      else { return false }
      let frame = CGRect(x: columns.lowerBound, y: top, width: columns.count, height: tall)
      return draw(Tile(image: image, crop: crop, frame: frame))
    }
    for piece in layout.pieces {
      switch piece.source {
      case .first, .head, .tail:
        let image =
          piece.source == .first
          ? sources.first : piece.source == .head ? sources.head : sources.tail
        guard
          place(image, rows: piece.rows, top: piece.top, tall: piece.height, columns: piece.columns)
        else { return false }
      case .strips:
        var cursor = piece.rows.lowerBound
        for strip in sources.strips {
          let overlap = strip.range.clamped(to: piece.rows)
          guard !overlap.isEmpty else { continue }
          guard overlap.lowerBound == cursor,
            place(
              strip.image(),
              rows: (overlap.lowerBound - strip.range.lowerBound)..<(overlap.upperBound
                - strip.range.lowerBound),
              top: piece.top + overlap.lowerBound - piece.rows.lowerBound, tall: overlap.count,
              columns: piece.columns)
          else { return false }
          cursor = overlap.upperBound
        }
        guard cursor == piece.rows.upperBound else { return false }
      }
    }
    return true
  }

  /// `rows` × `columns` (image pixels) of `image`, whose pixels are `scale` per image pixel,
  /// widened to whole pixels of it and at least one each way.
  private static func cropRect(
    _ image: CGImage, rows: Range<Int>, columns: Range<Int>, scale: CGFloat
  )
    -> CGRect?
  {
    let left = (CGFloat(columns.lowerBound) * scale).rounded(.down)
    let top = (CGFloat(rows.lowerBound) * scale).rounded(.down)
    let right = max(left + 1, (CGFloat(columns.upperBound) * scale).rounded(.up))
    let bottom = max(top + 1, (CGFloat(rows.upperBound) * scale).rounded(.up))
    let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    let rect = CGRect(x: left, y: top, width: right - left, height: bottom - top)
      .intersection(bounds)
    return rect.isNull || rect.isEmpty ? nil : rect
  }
}
