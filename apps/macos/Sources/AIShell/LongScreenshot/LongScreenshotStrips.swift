import CoreGraphics
import Foundation
import Synchronization

/// The rows later frames add to a long screenshot, above and below the first frame's, in
/// chunks of up to ``chunkRows`` rows. The chunk at the growing end of each side stays raw while
/// it fills; a full chunk is compressed (LZ4, a few milliseconds), so a long capture costs far
/// less memory than its pixels while the frozen desktop is still held for Esc. Each chunk keeps
/// a small thumbnail for the preview strip, which therefore never decompresses anything.
nonisolated struct LongScreenshotStrips: Sendable {
  static let chunkRows = 256

  struct Chunk: Sendable {
    let top: Int
    let rows: Int
    let thumbnail: LongScreenshotThumbnails.Image
    fileprivate let pixels: Pixels
    var range: Range<Int> { top..<(top + rows) }
  }

  /// The capture queue owns open chunks. A sealed chunk is immutable to the
  /// renderer, including when the user exports before compression finishes.
  fileprivate enum Pixels: Sendable {
    case open(LongScreenshotRows)
    case sealed(Sealed)
  }

  /// Packed strips and private backlog frames can both be read while
  /// background compression finishes.
  final class Sealed: Sendable {
    private enum Contents: Sendable {
      case raw(LongScreenshotRows)
      case compressed(Data)
    }

    // Serial packing bounds scratch space. Queued jobs hold no document or
    // pixel buffers alive after cancellation, trimming or a quick export.
    private static let queue = DispatchQueue(
      label: "com.junerdd.ai.long-screenshot.pack", qos: .utility, autoreleaseFrequency: .workItem)
    private let contents: Mutex<Contents>
    private let width: Int
    private let count: Int

    init(
      _ rows: LongScreenshotRows, compress: Bool = true, packed: (@Sendable (Int) -> Void)? = nil
    ) {
      width = rows.width
      count = rows.count
      contents = Mutex(.raw(rows))
      guard compress else { return }
      Self.queue.async { [weak self] in
        guard let self, let bytes = self.pack() else { return }
        packed?(bytes)
      }
    }

    func unpack() -> LongScreenshotRows? {
      switch contents.withLock({ $0 }) {
      case .raw(let rows): return rows
      case .compressed(let data):
        guard let raw = try? (data as NSData).decompressed(using: .lz4) as Data,
          raw.count == width * count * 4
        else { return nil }
        return LongScreenshotRows(width: width, count: count, data: raw)
      }
    }

    private func pack() -> Int? {
      guard case .raw(let rows) = contents.withLock({ $0 }),
        let data = try? (rows.data as NSData).compressed(using: .lz4) as Data,
        data.count < rows.data.count
      else { return nil }
      contents.withLock { $0 = .compressed(data) }
      return data.count
    }
  }

  let width: Int
  let thumbnails: LongScreenshotThumbnails
  /// Top to bottom on each side; `above.first` and `below.last` are the growing ends.
  private(set) var above: [Chunk] = []
  private(set) var below: [Chunk] = []

  var chunks: [Chunk] { above + below }

  init(width: Int, thumbnails: LongScreenshotThumbnails) {
    self.width = width
    self.thumbnails = thumbnails
  }

  /// `rows` become document rows from `top` down, just below everything below.
  mutating func append(_ rows: LongScreenshotRows, top: Int) {
    var next = 0
    if let index = below.indices.last, below[index].rows < Self.chunkRows,
      below[index].range.upperBound == top, case .open(let raw) = below[index].pixels
    {
      let taken = min(rows.count, Self.chunkRows - below[index].rows)
      let merged = rows.slice(0..<taken).appended(to: raw)
      below[index] = chunk(merged, top: below[index].top)
      next = taken
    }
    while next < rows.count {
      let taken = min(rows.count - next, Self.chunkRows)
      below.append(chunk(rows.slice(next..<(next + taken)), top: top + next))
      next += taken
    }
  }

  /// `rows` become document rows from `top` down, just above everything above.
  mutating func prepend(_ rows: LongScreenshotRows, top: Int) {
    var remaining = rows.count
    if let first = above.first, first.rows < Self.chunkRows, first.top == top + rows.count,
      case .open(let raw) = first.pixels
    {
      let taken = min(rows.count, Self.chunkRows - first.rows)
      let merged = raw.appended(to: rows.slice((rows.count - taken)..<rows.count))
      above[0] = chunk(merged, top: first.top - taken)
      remaining -= taken
    }
    while remaining > 0 {
      let taken = min(remaining, Self.chunkRows)
      let start = remaining - taken
      above.insert(chunk(rows.slice(start..<remaining), top: top + start), at: 0)
      remaining = start
    }
  }

  /// Keeps only the document rows `above` and `below` hold now (an edge cut an overshoot).
  mutating func keep(above kept: Range<Int>?, below keptBelow: Range<Int>?) {
    above = trimmed(above, to: kept)
    below = trimmed(below, to: keptBelow)
  }

  /// A chunk's pixels, decompressed when packed.
  static func pixels(of chunk: Chunk, width: Int) -> LongScreenshotRows? {
    switch chunk.pixels {
    case .open(let rows): return rows
    case .sealed(let storage):
      guard let rows = storage.unpack(), rows.width == width, rows.count == chunk.rows else {
        return nil
      }
      return rows
    }
  }

  private func chunk(_ rows: LongScreenshotRows, top: Int) -> Chunk {
    let storage: Pixels = rows.count < Self.chunkRows ? .open(rows) : .sealed(Sealed(rows))
    return Chunk(top: top, rows: rows.count, thumbnail: thumbnails.make(rows), pixels: storage)
  }

  private func trimmed(_ chunks: [Chunk], to kept: Range<Int>?) -> [Chunk] {
    guard let kept else { return [] }
    return chunks.compactMap { chunk in
      let range = chunk.range.clamped(to: kept)
      guard !range.isEmpty else { return nil }
      guard range != chunk.range else { return chunk }
      guard let pixels = Self.pixels(of: chunk, width: width) else { return nil }
      let rows = pixels.slice((range.lowerBound - chunk.top)..<(range.upperBound - chunk.top))
      return self.chunk(rows, top: range.lowerBound)
    }
  }
}

/// Small copies of rows for the preview strip, at one scale for the whole capture.
nonisolated struct LongScreenshotThumbnails: Sendable {
  /// Thumbnails are at most this wide: the preview strip is narrower at any backing scale.
  static let maximumWidth: CGFloat = 320

  /// Thumbnail pixels per image pixel.
  let scale: CGFloat
  let space: CGColorSpace

  init(width: Int, space: CGColorSpace) {
    scale = min(1, Self.maximumWidth / CGFloat(max(1, width)))
    self.space = space
  }

  typealias Image = LongScreenshotRaster<CGImage?>

  func make(_ rows: LongScreenshotRows) -> Image {
    Image { scaled(rows) }
  }

  private func scaled(_ rows: LongScreenshotRows) -> CGImage? {
    guard let image = rows.image(in: space) else { return nil }
    let width = max(1, Int((CGFloat(rows.width) * scale).rounded()))
    let height = max(1, Int((CGFloat(rows.count) * scale).rounded()))
    guard
      let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: space, bitmapInfo: LongScreenshotRows.bitmapInfo.rawValue)
    else { return nil }
    context.interpolationQuality = .medium
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage()
  }
}

/// A pixel source shared by successive immutable preview snapshots.
/// The preview consumer alone pays for rasterization. After the first
/// draw, only the small result survives, including across revisits.
nonisolated final class LongScreenshotRaster<Value: Sendable>: Sendable {
  private enum Content: Sendable {
    case pending(@Sendable () -> Value)
    case rendered(Value)
  }

  private let content: Mutex<Content>

  init(_ draw: @escaping @Sendable () -> Value) {
    content = Mutex(.pending(draw))
  }

  var value: Value {
    content.withLock { content in
      switch content {
      case .pending(let draw):
        let result = draw()
        content = .rendered(result)
        return result
      case .rendered(let result): return result
      }
    }
  }
}
