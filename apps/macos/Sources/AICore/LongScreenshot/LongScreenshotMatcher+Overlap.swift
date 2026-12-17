import Foundation

extension LongScreenshotMatcher {
  /// Keep even an ambiguous overlap in the comparison. Otherwise a short
  /// piece of a repeating row in the opposite direction could outrank an
  /// almost full viewport with several possible matches.
  private struct Run {
    let offset: Int
    let length: Int
    let unique: Bool
    let repeatedInside: Bool
  }

  static func orderedOffset(
    _ frame: LongScreenshotSignature, after prior: LongScreenshotSignature, known: Static,
    preferred: LongScreenshotDirection, continuing: Bool = false,
    compatible: (Int) -> Bool = { _ in true }, corroborated: (Int) -> Bool
  ) -> Int? {
    let first = overlap(frame, after: prior, known: known, direction: preferred)
    if let first, corroborated(first.offset), compatible(first.offset) {
      if first.unique { return first.offset }
      // A repeated footer can also match a few rows at the other edge.
      // Require both a matching event boundary and independently identified
      // details throughout the longer, pixel-exact overlap.
      if first.length > abs(first.offset),
        spansDetails(frame, prior, offset: first.offset, known: known, acrossRows: true)
      {
        return first.offset
      }
    }
    let second = overlap(frame, after: prior, known: known, direction: preferred.opposite)
    // Compare competing directions against pixels that were already
    // placed at the implied position. An exact reverse suffix in a
    // repeated card often contradicts the earlier viewport above it.
    let a = first.flatMap { compatible($0.offset) ? $0 : nil }
    let b = second.flatMap { compatible($0.offset) ? $0 : nil }
    guard (a?.length ?? 0) != (b?.length ?? 0),
      let best = (a?.length ?? 0) > (b?.length ?? 0) ? a : b, best.unique
    else { return nil }
    if best.length < abs(best.offset), best.repeatedInside {
      guard continuing, best.offset == first?.offset,
        hasStructure(frame, offset: best.offset, known: known)
      else { return nil }
    }
    return best.offset
  }

  /// A unique ordering can identify a sequence even when every icon and
  /// line of text occurs elsewhere. Require structure at two heights in
  /// the proven overlap, so a plain edge or a single heading cannot do it.
  static func hasStructure(
    _ frame: LongScreenshotSignature, offset: Int, known: Static
  ) -> Bool {
    let region = movingRegion(rows: frame.rows, known: known)
    let overlap = region.clamped(to: (region.lowerBound - offset)..<(region.upperBound - offset))
    guard overlap.count > minimumOverlap else { return false }
    let active = movingSegments(
      segments: frame.segments, columns: frame.columns.count, known: known)
    var first: Int?
    for row in overlap.dropFirst() {
      guard active.contains(where: { frame.cell(row - 1, $0) != frame.cell(row, $0) }) else {
        continue
      }
      if let first {
        if row - first >= minimumOverlap { return true }
      } else {
        first = row
      }
    }
    return false
  }

  /// A large reported scroll need not be a large movement. Require
  /// independently identifiable details on a majority of active columns
  /// when accepting a displacement that the scroll events cannot explain.
  static func distinguishesPage(
    _ frame: LongScreenshotSignature, _ prior: LongScreenshotSignature, offset: Int,
    known: Static
  ) -> Bool {
    let region = movingRegion(rows: frame.rows, known: known)
    let overlap = region.clamped(to: (region.lowerBound - offset)..<(region.upperBound - offset))
    let active = movingSegments(
      segments: frame.segments, columns: frame.columns.count, known: known)
    var seen = Set<Int>()
    for entry in frame.votesSample where entry.row & 1 != 0 {
      let col = Int(entry.segment)
      let row = Int(entry.row)
      guard active.contains(col), !seen.contains(col), overlap.contains(row),
        frame.location(of: entry) == .unique(row),
        prior.location(of: entry) == .unique(row + offset)
      else { continue }
      seen.insert(col)
      if seen.count * 2 > active.count { return true }
    }
    return false
  }

  /// A chat bubble or a table can have no unique cell at all. Look for the
  /// complete ordered suffix/prefix shared by two consecutive viewports.
  /// A row is a vector of all active cell hashes, including empty cells.
  /// KMP gives every possible overlap in one pass, even for periodic content.
  private static func overlap(
    _ frame: LongScreenshotSignature, after prior: LongScreenshotSignature, known: Static,
    direction: LongScreenshotDirection
  ) -> Run? {
    guard frame.rows == prior.rows, frame.segments == prior.segments, frame.segments > 0,
      frame.columns.count == prior.columns.count
    else { return nil }
    let region = movingRegion(rows: frame.rows, known: known)
    let columns = movingSegments(
      segments: frame.segments, columns: frame.columns.count, known: known)
    let n = region.count
    guard n > minimumEvidenceRows, !columns.isEmpty else { return nil }

    // For an upward move the old viewport supplies the prefix instead.
    let down = direction == .down
    let prefix = down ? frame : prior
    let suffix = down ? prior : frame
    let stride = frame.segments
    let start = region.lowerBound * stride + columns.lowerBound
    let bytes = columns.count * MemoryLayout<UInt64>.stride
    return prefix.cells.withUnsafeBufferPointer { a in
      suffix.cells.withUnsafeBufferPointer { b in
        let pattern = a.baseAddress! + start
        let text = b.baseAddress! + start
        var border = [Int](repeating: 0, count: n)
        func advance(_ length: Int, with row: UnsafePointer<UInt64>) -> Int {
          var count = length
          while memcmp(pattern + count * stride, row, bytes) != 0 {
            guard count > 0 else { return 0 }
            count = border[count - 1]
          }
          return count + 1
        }
        for i in 1..<n {
          border[i] = advance(border[i - 1], with: pattern + i * stride)
        }
        var length = 0
        var interior = 0
        for i in 0..<n {
          interior = max(interior, length)
          length = advance(length, with: text + i * stride)
        }
        guard length < n, length >= minimumEvidenceRows else { return nil }

        // A constant run conveys no position. Every shorter alignment is a
        // border of the longest one. If another contains a transition too,
        // the two frames cannot distinguish which copy they have in common.
        let alternative = border[length - 1]
        let change = (1..<length).first {
          memcmp(pattern, pattern + $0 * stride, bytes) != 0
        }
        return Run(
          offset: down ? n - length : length - n, length: length,
          unique: change.map { $0 >= alternative } ?? false,
          repeatedInside: interior >= length && border.contains { $0 >= length })
      }
    }
  }
}
