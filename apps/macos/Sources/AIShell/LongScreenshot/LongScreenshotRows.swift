import AICore
import CoreGraphics
import Foundation

/// Rows of BGRA pixels copied out of a frame, packed `width × 4` bytes apart: the first frame,
/// the head and tail, and each strip's chunks. The assembled image never retains
/// a capture surface or a buffer from the ingress pool.
nonisolated struct LongScreenshotRows: Sendable {
  let width: Int
  let count: Int
  private(set) var data: Data

  var bytesPerRow: Int { width * 4 }

  init(width: Int, count: Int, data: Data) {
    self.width = width
    self.count = count
    self.data = data
  }

  /// Pack each selection once. Contiguous rows need a single copy. A source with
  /// row padding or wider measurement columns must skip those bytes on every row.
  init(copying rows: Range<Int>, of base: UnsafeRawPointer, bytesPerRow: Int, width: Int) {
    self.width = width
    count = rows.count
    if bytesPerRow == width * 4 {
      data = Data(
        bytes: base.advanced(by: rows.lowerBound * bytesPerRow), count: count * bytesPerRow)
      return
    }
    data = Data(count: count * width * 4)
    replace(rows, of: base, bytesPerRow: bytesPerRow)
  }

  /// Reuse stable-sized buffers. The visible margins can grow during elastic scrolling.
  /// Data copies on write if the frozen first frame still uses these bytes.
  mutating func replace(_ rows: Range<Int>, of base: UnsafeRawPointer, bytesPerRow: Int) {
    if rows.count != count {
      self = Self(copying: rows, of: base, bytesPerRow: bytesPerRow, width: width)
      return
    }
    guard count > 0 else { return }
    let packed = width * 4
    let first = base.advanced(by: rows.lowerBound * bytesPerRow)
    data.withUnsafeMutableBytes { destination in
      guard let start = destination.baseAddress else { return }
      if bytesPerRow == packed {
        start.copyMemory(from: first, byteCount: destination.count)
        return
      }
      for row in 0..<rows.count {
        start.advanced(by: row * packed).copyMemory(
          from: first.advanced(by: row * bytesPerRow), byteCount: packed)
      }
    }
  }

  /// These rows below `other`'s.
  func appended(to other: LongScreenshotRows) -> LongScreenshotRows {
    LongScreenshotRows(width: width, count: other.count + count, data: other.data + data)
  }

  /// Rows `range` of these.
  func slice(_ range: Range<Int>) -> LongScreenshotRows {
    let clamped = range.clamped(to: 0..<count)
    if clamped == 0..<count { return self }
    let bytes = (clamped.lowerBound * bytesPerRow)..<(clamped.upperBound * bytesPerRow)
    return LongScreenshotRows(width: width, count: clamped.count, data: data.subdata(in: bytes))
  }

  /// The rows as an image in `space`, sharing their bytes; nil when there are none.
  func image(in space: CGColorSpace) -> CGImage? {
    guard count > 0, let provider = CGDataProvider(data: data as CFData) else { return nil }
    return CGImage(
      width: width, height: count, bitsPerComponent: 8, bitsPerPixel: 32,
      bytesPerRow: bytesPerRow, space: space, bitmapInfo: Self.bitmapInfo, provider: provider,
      decode: nil, shouldInterpolate: false, intent: .defaultIntent)
  }

  /// ScreenCaptureKit's BGRA: 32-bit little-endian words with alpha first (opaque here).
  static let bitmapInfo = CGBitmapInfo(
    rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
  )
}

/// The document already owns the middle of an accepted frame. For a jump
/// across the whole selection only its uncommitted margins can bridge the gap.
/// Preserve a held elastic excursion too, until the following frame resolves it.
nonisolated struct LongScreenshotMargins: Sendable {
  private(set) var position = 0
  private var upper: LongScreenshotRows
  private var lower: LongScreenshotRows
  private let area: Range<Int>

  init(first: LongScreenshotRows, geometry: LongScreenshotGeometry) {
    area = geometry.areaRows
    upper = first.slice(geometry.headRows)
    lower = first.slice(geometry.tailRows)
  }

  mutating func capture(_ stitch: LongScreenshotStitch, base: UnsafeRawPointer, bytesPerRow: Int) {
    position = stitch.position
    let band = stitch.geometry.bandRows
    let committed = (stitch.lo - position)..<(stitch.hi - position)
    let kept = committed.clamped(to: stitch.movingRows)
    upper.replace(
      area.lowerBound..<(band.lowerBound + kept.lowerBound), of: base, bytesPerRow: bytesPerRow)
    lower.replace(
      (band.lowerBound + kept.upperBound)..<area.upperBound, of: base, bytesPerRow: bytesPerRow)
  }

  /// Only an edge extension or rows between that edge and the next cut
  /// may come from this frame. Never return stale pixels from the middle.
  func slice(_ rows: Range<Int>) -> LongScreenshotRows? {
    guard !rows.isEmpty, rows.clamped(to: area) == rows else { return nil }
    let end = area.upperBound - lower.count
    if rows.lowerBound >= end {
      return lower.slice((rows.lowerBound - end)..<(rows.upperBound - end))
    }
    guard rows.upperBound <= area.lowerBound + upper.count else { return nil }
    return upper.slice((rows.lowerBound - area.lowerBound)..<(rows.upperBound - area.lowerBound))
  }
}
