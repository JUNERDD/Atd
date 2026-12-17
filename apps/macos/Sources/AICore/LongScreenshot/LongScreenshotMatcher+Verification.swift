import Foundation

/// Independent checks on a proposed translation. The registration peaks are
/// nominated by individual cells, but an icon or label can repeat on every
/// card. The other fields on the same rows must agree on which card it is.
extension LongScreenshotMatcher {
  /// Strictly compare all active cells, including unchanged text and empty margins.
  /// This can disambiguate independently proposed offsets, but never prove motion.
  static func coincides(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature,
    offset: Int, known: Static
  ) -> Bool {
    guard frame.rows == reference.rows, frame.segments == reference.segments,
      frame.columns.count == reference.columns.count, frame.segments > 0
    else { return false }
    let region = movingRegion(rows: frame.rows, known: known)
    let overlap = region.clamped(to: (region.lowerBound - offset)..<(region.upperBound - offset))
    guard overlap.count >= minimumEvidenceRows else { return false }
    let segments = movingSegments(
      segments: frame.segments, columns: frame.columns.count, known: known)
    if segments.count == frame.segments {
      let first = overlap.lowerBound * frame.segments
      let shifted = (overlap.lowerBound + offset) * frame.segments
      let bytes = overlap.count * frame.segments * MemoryLayout<UInt64>.stride
      return frame.cells.withUnsafeBufferPointer { a in
        reference.cells.withUnsafeBufferPointer { b in
          memcmp(a.baseAddress! + first, b.baseAddress! + shifted, bytes) == 0
        }
      }
    }
    for row in overlap {
      for segment in segments
      where frame.cell(row, segment) != reference.cell(row + offset, segment) {
        return false
      }
    }
    return true
  }

  enum Proof {
    case exact, consistent, conflict, insufficient
    var valid: Bool { self == .exact || self == .consistent }
  }

  /// An overlay affects one compact span of columns across the disputed
  /// rows. It cannot explain separate changed fields on opposite sides.
  /// Both callers visit the cells in row order.
  private struct Disputes {
    private var left = Int.max
    private var right = -1
    private var cells = 0
    private var lastRow = -1
    private(set) var rows = 0

    mutating func record(_ row: Int, _ column: Int) {
      if row != lastRow {
        rows += 1
        lastRow = row
      }
      left = min(left, column)
      right = max(right, column)
      cells += 1
    }

    func localized(in columns: Range<Int>) -> Bool {
      guard rows > 0 else { return false }
      let width = right - left + 1
      return width * 2 < columns.count && Double(cells) >= Double(width * rows) * minimumScore
    }
  }

  /// Only even rows can nominate a displacement. Inspect every other row at
  /// the proposed alignment without dropping the worst columns or a patch.
  static func proof(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature, offset: Int,
    known: Static
  ) -> Proof {
    guard frame.rows == reference.rows, frame.segments == reference.segments,
      frame.columns.count == reference.columns.count
    else { return .insufficient }
    let region = movingRegion(rows: frame.rows, known: known)
    let overlap = region.clamped(to: (region.lowerBound - offset)..<(region.upperBound - offset))
    guard overlap.count >= minimumEvidenceRows else { return .insufficient }
    let columns = movingSegments(
      segments: frame.segments, columns: frame.columns.count, known: known)
    let identical = coincides(frame, reference, offset: offset, known: known)

    // If the overlap is too short for the profile, the independent rows
    // must supply the full minimum on their own.
    let needed = overlap.count < minimumOverlap ? minimumEvidenceRows : minimumEvidenceRows / 2
    var independent = false
    var anchors = 0
    var disputes = Disputes()
    var checked = 0
    var firstAnchor = Int.max
    var lastAnchor = -1
    var lastVote = -1
    for entry in frame.votesSample where entry.row & 1 != 0 {
      let row = Int(entry.row)
      let col = Int(entry.segment)
      guard overlap.contains(row), columns.contains(col),
        frame.cell(row, col) != reference.cell(row, col)
      else { continue }
      if identical {
        if lastAnchor != row {
          lastAnchor = row
          anchors += 1
        }
        // Repeated pixels verify continuity but cannot identify a card.
        if !independent { independent = reference.location(of: entry) == .unique(row + offset) }
        if anchors >= needed && independent { return .exact }
        continue
      }
      let location = reference.location(of: entry)
      if location == .repeated { continue }
      if lastVote != row {
        checked += 1
        lastVote = row
      }
      if location == .unique(row + offset) {
        if lastAnchor != row {
          firstAnchor = min(firstAnchor, row)
          lastAnchor = row
          anchors += 1
        }
      } else {
        disputes.record(row, col)
      }
    }
    if identical { return .insufficient }
    guard overlap.count >= minimumOverlap, anchors >= needed else {
      return disputes.rows > 0 ? .conflict : .insufficient
    }
    if Double(checked - disputes.rows) >= Double(checked) * minimumInformativeScore {
      return .consistent
    }
    return lastAnchor - firstAnchor >= 2 * minimumOverlap && disputes.localized(in: columns)
      ? .consistent : .conflict
  }

  /// A coordinate is already proposed. Check for displaced text on either
  /// side of the join, including text replaced by a uniform cell. A cursor,
  /// hover or video can only explain a localized column span.
  static func agrees(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature, offset: Int,
    known: Static
  ) -> Bool {
    if offset == 0 {
      if coincides(frame, reference, offset: 0, known: known)
        || isStill(frame, reference, known: known)
      {
        return true
      }
    } else if proof(frame, reference, offset: offset, known: known) != .conflict {
      return true
    }
    let region = movingRegion(rows: frame.rows, known: known)
    let overlap = region.clamped(to: (region.lowerBound - offset)..<(region.upperBound - offset))
    let columns = movingSegments(
      segments: frame.segments, columns: frame.columns.count, known: known)
    var changes = Disputes()
    for row in overlap {
      for col in columns where frame.cell(row, col) != reference.cell(row + offset, col) {
        changes.record(row, col)
      }
    }
    return changes.localized(in: columns)
      || (offset != 0 && hasCommonRun(frame, reference, offset: offset, known: known))
  }

  /// A single repeated heading can produce a perfect overlap. Resolve competing
  /// peaks and possible gaps using identifying features at separate heights or
  /// in nonadjacent columns.
  static func spansDetails(
    _ frame: LongScreenshotSignature, _ prior: LongScreenshotSignature, offset: Int,
    known: Static, acrossRows: Bool = false
  ) -> Bool {
    if acrossRows, !coincides(frame, prior, offset: offset, known: known) { return false }
    let region = movingRegion(rows: frame.rows, known: known)
    let overlap = region.clamped(to: (region.lowerBound - offset)..<(region.upperBound - offset))
    let columns = movingSegments(
      segments: frame.segments, columns: frame.columns.count, known: known)
    var first = Int.max
    var left = columns.upperBound
    var right = columns.lowerBound - 1
    for entry in frame.votesSample where entry.row & 1 != 0 {
      let row = Int(entry.row)
      let column = Int(entry.segment)
      guard overlap.contains(row), columns.contains(column),
        prior.location(of: entry) == .unique(row + offset)
      else { continue }
      first = min(first, row)
      left = min(left, column)
      right = max(right, column)
      if row - first >= minimumOverlap || (!acrossRows && right - left > 1) { return true }
    }
    return false
  }

  /// Stillness requires agreement across moving columns, allowing localized changes
  /// such as a caret blink. A featureless band cannot establish stillness.
  static func isStill(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature,
    known: Static = .none, minimumInformativeCells: Int = 0
  ) -> Bool {
    guard frame.rows == reference.rows, frame.segments == reference.segments else { return false }
    // The pinned header may be the only text on screen. It says nothing about
    // whether the empty rows beneath it actually moved.
    let region = movingRegion(rows: frame.rows, known: known)
    let rows = region.count
    let segments = frame.segments
    guard rows > 0, segments > 0 else { return false }
    let movingSegs = movingSegments(
      segments: segments, columns: frame.columns.count, known: known)
    let segLo = movingSegs.lowerBound
    let segHi = movingSegs.upperBound
    let maxMismatchedInformative =
      Int((Double(rows * movingSegs.count) * (1.0 - minimumStillShare)).rounded(.up)) + 1
    var informative = 0
    var same = 0
    var changedCells = 0
    var wideChangeRows = 0
    var firstChangedRow = -1
    var lastChangedRow = -1
    var segUnionInfo = [Int](repeating: 0, count: segments)
    var segFrameInfo = [Int](repeating: 0, count: segments)
    var segRefInfo = [Int](repeating: 0, count: segments)
    var segSame = [Int](repeating: 0, count: segments)
    let aborted = frame.cells.withUnsafeBufferPointer { fcBuf in
      frame.informative.withUnsafeBufferPointer { fiBuf in
        reference.cells.withUnsafeBufferPointer { rcBuf in
          reference.informative.withUnsafeBufferPointer { riBuf in
            let fCells = fcBuf.baseAddress!
            let fInfo = fiBuf.baseAddress!
            let rCells = rcBuf.baseAddress!
            let rInfo = riBuf.baseAddress!
            var row = region.lowerBound
            while row < region.upperBound {
              let rowBase = row &* segments
              var seg = segLo
              var rowChanges = 0
              while seg < segHi {
                let idx = rowBase &+ seg
                let equal = fCells[idx] == rCells[idx]
                if !equal {
                  rowChanges &+= 1
                  changedCells &+= 1
                }
                let fi = fInfo[idx]
                let ri = rInfo[idx]
                if fi { segFrameInfo[seg] &+= 1 }
                if ri { segRefInfo[seg] &+= 1 }
                if fi || ri {
                  informative &+= 1
                  segUnionInfo[seg] &+= 1
                  if equal {
                    same &+= 1
                    segSame[seg] &+= 1
                  }
                }
                seg &+= 1
              }
              if rowChanges > 0 {
                if firstChangedRow < 0 { firstChangedRow = row }
                lastChangedRow = row
                if rowChanges > 2 { wideChangeRows &+= 1 }
                if wideChangeRows > 0, informative - same > maxMismatchedInformative {
                  return true
                }
              }
              row &+= 1
            }
            return false
          }
        }
      }
    }
    if aborted || informative < minimumInformativeCells { return false }
    guard informative > 0 else { return false }
    for seg in movingSegs {
      if segFrameInfo[seg] >= 8, segRefInfo[seg] >= 8, segSame[seg] * 2 < segUnionInfo[seg] {
        return false
      }
    }
    if Double(same) / Double(informative) >= minimumStillShare {
      if wideChangeRows >= 8, Double(same) / Double(informative) < 0.98 { return false }
      return true
    }
    guard segments >= 3, wideChangeRows == 0, firstChangedRow >= 0 else { return false }
    return lastChangedRow - firstChangedRow + 1 <= max(40, rows / 8)
      && changedCells <= max(48, rows / 5)
      && same >= 4
  }
}
