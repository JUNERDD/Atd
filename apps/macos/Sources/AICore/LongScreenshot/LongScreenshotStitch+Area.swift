import Foundation

/// Extended scroll-area matching, boundary stillness
/// re-anchoring, and statics projection for ``LongScreenshotStitch``.
///
/// ScreenCaptureKit streams the vertical union of the selection and the scroll area, so frames hold
/// ``LongScreenshotGeometry/areaRows`` even when ``LongScreenshotGeometry/bandRows`` is a narrow
/// slice inside it, and across ``LongScreenshotGeometry/measuredColumns`` of the scroll area, which
/// may reach past the selection's. Matching prefers the scroll-area signature whenever present so
/// repeating card grids inside a narrow band never alias against wider non-repeating context and
/// a band over empty space follows the content beside it, while keeping the stitched document
/// bounds strictly equal to what passed through the selection box.
extension LongScreenshotStitch {
  /// The static parts in use across ``LongScreenshotGeometry/areaRows``, side columns counted in
  /// the scroll area signature's own columns.
  var areaApplied: LongScreenshotMatcher.Static {
    var parts = areaStatics ?? .none
    parts.left = areaLeftSide.pairs >= 2 ? areaLeftSide.columns : 0
    parts.right = areaRightSide.pairs >= 2 ? areaRightSide.columns : 0
    return parts
  }

  /// Moving rows of ``LongScreenshotGeometry/areaRows`` expressed in band-relative coordinates
  /// (`0` at `bandRows.lowerBound`), always spanning at least ``movingRows``.
  var areaMovingInBand: Range<Int> {
    let head = geometry.headRows.count
    let moving = movingRows
    let areaMoving = LongScreenshotMatcher.movingRegion(
      rows: geometry.areaRows.count, known: areaApplied)
    var lower = areaMoving.lowerBound - head
    var upper = areaMoving.upperBound - head
    if (statics?.top ?? 0) > 0 { lower = max(lower, moving.lowerBound) }
    if (statics?.bottom ?? 0) > 0 { upper = min(upper, moving.upperBound) }
    lower = min(lower, moving.lowerBound)
    upper = max(upper, moving.upperBound)
    return lower..<upper
  }

  /// Maximum single-step displacement a reference can bridge during fallback matching.
  var matchWindowRows: Int {
    current.area != nil ? max(movingRows.count, areaMovingInBand.count) : movingRows.count
  }

  /// Snaps residual drift back to `low` or `high` when `current` is `.still` and the screen has
  /// returned to a stitched boundary with sufficient moving-segment informative evidence.
  func reanchorBoundaryIfStill(
    frame: LongScreenshotSignature, area: LongScreenshotSignature?, at time: Double
  ) -> FrameMatch? {
    guard let dir = edges.recentRequest(at: time)?.direction else { return nil }
    let boundary: Reference? =
      switch dir {
      case .up where current.position > low.position: low
      case .down where current.position < high.position: high
      default: nil
      }
    // A distant page can repeat the same sparse header. A stationary frame
    // may correct local drift, but it cannot prove a jump across the document.
    guard let boundary, abs(current.position - boundary.position) < matchWindowRows else {
      return nil
    }
    if let area, let boundaryArea = boundary.area {
      guard
        LongScreenshotMatcher.isStill(
          area, boundaryArea, known: areaApplied, minimumInformativeCells: 16)
      else { return nil }
      return FrameMatch(
        outcome: .still, reference: boundary, source: .area,
        reanchoredStill: true)
    }
    guard
      LongScreenshotMatcher.isStill(
        frame, boundary.signature, known: applied, minimumInformativeCells: 16)
    else { return nil }
    return FrameMatch(
      outcome: .still, reference: boundary, source: .band,
      reanchoredStill: true)
  }

  /// Adopts a moving pair's static parts measured on ``LongScreenshotGeometry/areaRows`` and
  /// projects any static header, footer, or side columns overlapping ``LongScreenshotGeometry/bandRows``
  /// and the band's compared columns.
  mutating func adoptArea(_ pair: LongScreenshotMatcher.Static) {
    Self.count(pair.left, into: &areaLeftSide)
    Self.count(pair.right, into: &areaRightSide)
    let sides = bandSides(ofArea: pair)
    if var known = areaStatics {
      known.top = min(known.top, pair.top)
      known.bottom = min(known.bottom, pair.bottom)
      areaStatics = known
    } else {
      areaStatics = LongScreenshotMatcher.Static(
        top: pair.top, bottom: pair.bottom, left: 0, right: 0)
    }
    let head = geometry.headRows.count
    let tail = geometry.tailRows.count
    let top = min(bandHeight, max(0, pair.top - head))
    let bottom = min(bandHeight - top, max(0, pair.bottom - tail))
    if top + bottom <= bandHeight - 2 * LongScreenshotMatcher.minimumOverlap {
      adopt(
        LongScreenshotMatcher.Static(
          top: top, bottom: bottom, left: sides.left, right: sides.right))
    } else {
      Self.count(sides.left, into: &leftSide)
      Self.count(sides.right, into: &rightSide)
    }
  }

  /// The part of a scroll-area pair's fixed side columns (counted from the edges of
  /// ``LongScreenshotGeometry/measuredColumns``) that lies over the band's compared columns,
  /// counted from those columns' edges; zero for a side column beside the band.
  func bandSides(ofArea pair: LongScreenshotMatcher.Static) -> (left: Int, right: Int) {
    let measured = geometry.measuredColumns
    let band = geometry.matchedStreamColumns
    let left =
      pair.left > 0 ? min(band.count, max(0, measured.lowerBound + pair.left - band.lowerBound)) : 0
    let right =
      pair.right > 0
      ? min(band.count, max(0, band.upperBound - (measured.upperBound - pair.right))) : 0
    return (left, right)
  }

  /// Takes in a moving pair's static parts: each only ever shrinks, since a row or column that
  /// moved once is not static.
  mutating func adopt(_ pair: LongScreenshotMatcher.Static) {
    if var known = statics {
      known.top = min(known.top, pair.top)
      known.bottom = min(known.bottom, pair.bottom)
      statics = known
    } else {
      statics = LongScreenshotMatcher.Static(
        top: pair.top, bottom: pair.bottom, left: 0, right: 0)
    }
    Self.count(pair.left, into: &leftSide)
    Self.count(pair.right, into: &rightSide)
  }

  static func count(_ columns: Int, into side: inout (pairs: Int, columns: Int)) {
    guard columns > 0 else { return }
    side = side.pairs == 0 ? (1, columns) : (side.pairs + 1, min(side.columns, columns))
  }

  mutating func remember(_ frame: Reference) {
    position = frame.position
    previous = current
    current = frame
    // A tentative elastic excursion is useful for tracking, but cannot vouch
    // for the edge of pixels that have never been written.
    guard frame.position + movingRows.upperBound <= hi,
      frame.position + movingRows.lowerBound >= lo
    else { return }
    if frame.position < low.position { low = frame }
    if frame.position > high.position { high = frame }
    recordWaypoint(frame)
  }
}
