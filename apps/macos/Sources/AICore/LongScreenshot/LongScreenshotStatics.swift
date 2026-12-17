import Foundation

/// Detect fixed edges by comparing pixels both in place and at the measured offset.
/// A repeated margin that agrees both ways and an exposed row outside the overlap
/// carry no evidence. A fixed column needs unchanged pixels and a neighboring
/// stationary feature, so a blank margin won't hide content later on.
enum LongScreenshotStatics {
  /// A static row or segment holds at most one mismatching cell (a progress bar in a header, a
  /// caret) for every this many cells that stayed.
  static let mismatchShare = 4

  static func detect(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature, offset: Int,
    known: LongScreenshotMatcher.Static
  ) -> LongScreenshotMatcher.Static {
    // Only uninterrupted runs touching an edge can be fixed. The first moving
    // row or column rules out the rest of that side, including on a fast reversal.
    let top = run(frame, reference, offset: offset, fromBottom: false)
    let bottom = run(frame, reference, offset: offset, fromBottom: true)
    // Statics that leave no room for two overlaps are not believable from one pair.
    guard top + bottom <= frame.rows - 2 * LongScreenshotMatcher.minimumOverlap else {
      return known
    }
    let moving = top..<(frame.rows - bottom)
    let columns = frame.columns.count
    var left = side(frame, reference, rows: moving, offset: offset, fromRight: false)
    var right = side(frame, reference, rows: moving, offset: offset, fromRight: true)
    let minMovingColumns = max(24, columns / 10)
    if left + right > columns - minMovingColumns {
      left = 0
      right = 0
    }
    return LongScreenshotMatcher.Static(top: top, bottom: bottom, left: left, right: right)
  }

  private enum Kind { case stayed, moved, blank }

  private static func rowKind(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature, row: Int, offset: Int
  ) -> Kind {
    let shifted = row + offset
    var stayed = 0
    var moved = 0
    var mismatched = 0
    for segment in 0..<frame.segments {
      let cell = frame.cell(row, segment)
      let same = cell == reference.cell(row, segment)
      let along = cell == reference.cell(shifted, segment)
      switch (same, along) {
      case (true, false): stayed += 1
      case (false, true): moved += 1
      case (false, false): mismatched += 1
      case (true, true): break
      }
    }
    if stayed > 0, moved == 0, mismatched * mismatchShare <= stayed { return .stayed }
    if stayed == 0, moved == 0, mismatched == 0 { return .blank }
    return .moved
  }

  /// For one edge the reference sees the overlapping pixels; for the other
  /// the new frame does. The same pair must yield the same fixed boundaries
  /// when a gesture is reversed. A vertical rule repeated in place and at the
  /// measured displacement says nothing about a sticky header.
  private static func run(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature,
    offset: Int, fromBottom: Bool
  ) -> Int {
    let inward = fromBottom ? offset < 0 : offset > 0
    let current = inward ? frame : reference
    let prior = inward ? reference : frame
    let shift = inward ? offset : -offset
    var end = 0
    for index in 0..<max(0, frame.rows - abs(offset)) {
      let row = fromBottom ? frame.rows - 1 - index : index
      switch rowKind(current, prior, row: row, offset: shift) {
      case .stayed: end = index + 1
      case .blank: continue
      case .moved: return end
      }
    }
    return end
  }

  /// Whether segment `segment`'s informative cells in the moving rows stayed in place.
  private static func segmentStayed(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature, segment: Int,
    rows: Range<Int>, offset: Int
  ) -> Bool {
    var stayed = 0
    var other = 0
    // Newly exposed rows cannot prove that a column stayed in place.
    // Repeated buttons agree both in place and at the measured offset.
    let overlap = rows.clamped(to: (rows.lowerBound - offset)..<(rows.upperBound - offset))
    for row in overlap where frame.isInformative(row, segment) {
      let cell = frame.cell(row, segment)
      let same = cell == reference.cell(row, segment)
      let shifted = row + offset
      let along = cell == reference.cell(shifted, segment)
      if same, !along { stayed += 1 } else if !same { other += 1 }
    }
    return stayed >= 2 && other * mismatchShare <= stayed
  }

  /// Only examine segments completely inside the unchanged column prefix.
  /// Blank margins can separate staying columns. End at the last informative
  /// column, at most one segment beyond the last completely stationary segment.
  private static func side(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature,
    rows: Range<Int>, offset: Int, fromRight: Bool
  ) -> Int {
    let columns = frame.columns.count
    let segments = frame.segments
    var run = 0
    for index in 0..<columns {
      let column = fromRight ? columns - 1 - index : index
      guard frame.columns[column] == reference.columns[column] else { break }
      if frame.columnsInformative[column] { run = index + 1 }
    }
    func covered(_ count: Int) -> Int {
      fromRight ? columns - columns * (segments - count) / segments : columns * count / segments
    }
    var limit = 0
    for index in 0..<segments {
      let segment = fromRight ? segments - 1 - index : index
      guard covered(index + 1) <= run,
        segmentStayed(frame, reference, segment: segment, rows: rows, offset: offset)
      else { break }
      limit = covered(min(index + 2, segments))
    }
    return min(run, limit)
  }
}
