import Foundation

/// How the stitched rows grow, and what the page's edges and the image's limit do to them.
///
/// A frame adds the rows it shows past either end of what is stitched, exactly from there: one
/// that would leave a gap (it matched a frame stitched under a larger static part, or the page
/// jumped past an edge) adds nothing and waits. Growth stops at an edge the page reached, but
/// not for good: a page that pauses (lazy loading, a slow repaint) can grow later, so a frame
/// beyond the elastic margin or two independently matched steps past the edge resume
/// stitching and drop what was kept past the edge. Growth stops for good at the image's
/// limit (``LongScreenshotGeometry/maxRows``), with the rows that still fit.
extension LongScreenshotStitch {
  static let maxWaypoints = 256
  static let waypointBudget = 48 * 1024 * 1024
  static let maxFallbackChecks = 48
  static let maxAreaFallbackChecks = 12

  /// The image's height in rows, as ``layout`` draws it.
  public var imageRows: Int {
    let geometry = self.geometry
    let moving = movingRows
    let band = geometry.bandRows
    let top =
      addedHead
      ? geometry.headRows.count + moving.lowerBound
      : band.lowerBound - geometry.selectionRows.lowerBound + moving.lowerBound
    let footer = bandHeight - moving.upperBound
    let bottom =
      addedTail
      ? footer + geometry.tailRows.count
      : footer + geometry.selectionRows.upperBound - band.upperBound
    return top + hi - lo + bottom
  }

  /// A single step larger than the elastic margin can reopen a previously reached edge.
  var resumeMargin: Int {
    max(LongScreenshotMatcher.minimumOverlap, movingRows.count / 3)
  }

  /// Whether the latest matched frame sits at the page's reached end, rather than scrolled up
  /// above an end reached earlier.
  public var isAtEnd: Bool {
    if clamp.atEnd { return true }
    guard reachedEnd else { return false }
    guard let endPosition else { return true }
    return position >= endPosition - resumeMargin
  }

  /// The rows a frame at `newPosition` adds before or after what is stitched; nil when it lies
  /// past them with a gap.
  mutating func grow(
    at newPosition: Int, hasArea: Bool, previousAreaPosition: Int?, cut: Int?
  ) -> Update? {
    let moving = movingRows
    let avail = hasArea ? areaMovingInBand : moving
    let top = newPosition + moving.lowerBound
    let bottom = newPosition + moving.upperBound
    let curDoc = (newPosition + avail.lowerBound)..<(newPosition + avail.upperBound)
    let prevDoc =
      (hasArea ? previousAreaPosition : nil).map {
        ($0 + avail.lowerBound)..<($0 + avail.upperBound)
      }
    let low = lo
    let high = hi
    // Hold one small step as a possible elastic excursion. If movement continues
    // the next frame covers both steps, including the rows withheld on the first.
    let resumesEnd =
      reachedEnd
      && endPosition.map {
        newPosition - $0 > resumeMargin || (position > $0 && newPosition > position)
      } == true
    let resumesStart =
      reachedStart
      && startPosition.map {
        $0 - newPosition > resumeMargin || (position < $0 && newPosition < position)
      } == true
    let down = (!reachedEnd || resumesEnd) && !reachedLimit && bottom > high
    let up = (!reachedStart || resumesStart) && !reachedLimit && top < low
    // A normal step cuts at the committed edge. A larger step or a repaint
    // may need rows from the last captured area up to a shared cut.
    let downCut = cut ?? max(high, curDoc.lowerBound)
    let upCut = cut ?? min(low, curDoc.upperBound)
    if down, downCut > high {
      guard let prevDoc, prevDoc.lowerBound <= high, prevDoc.upperBound >= downCut,
        curDoc.lowerBound <= downCut, downCut <= bottom
      else { return nil }
    }
    if up, upCut < low {
      guard let prevDoc, prevDoc.upperBound >= low, prevDoc.lowerBound <= upCut,
        curDoc.upperBound >= upCut, upCut >= top
      else { return nil }
    }
    var update = Update()
    if resumesEnd {
      reachedEnd = false
      endPosition = nil
      resetClamp()
      update.dropsTail = offersTail
      offersTail = false
    }
    if resumesStart {
      reachedStart = false
      startPosition = nil
      update.dropsHead = offersHead
      offersHead = false
    }
    if down {
      let rows = room(for: bottom - high)
      if rows > 0 {
        let needEnd = high + rows
        let split = min(needEnd, downCut)
        if split > high, let prevPos = previousAreaPosition {
          update.previousBelow = (high - prevPos)..<(split - prevPos)
        }
        if split < needEnd {
          update.below = (split - newPosition)..<(needEnd - newPosition)
        }
        stripsBelow = (stripsBelow?.lowerBound ?? high)..<needEnd
      }
    }
    if up, !reachedLimit {
      let rows = room(for: low - top)
      if rows > 0 {
        let needStart = low - rows
        let split = max(needStart, upCut)
        if split < low, let prevPos = previousAreaPosition {
          update.previousAbove = (split - prevPos)..<(low - prevPos)
        }
        if needStart < split {
          update.above = (needStart - newPosition)..<(split - newPosition)
        }
        stripsAbove = needStart..<(stripsAbove?.upperBound ?? low)
      }
    }
    return update
  }

  /// The page is at `edge`, if the image holds the latest frame's rows there: what was stitched
  /// past them is an overshoot and goes, and nothing more is stitched past it until the page
  /// grows. The scroll area's rows beyond the band, when they fit, are offered at each edge and
  /// join only while included.
  mutating func reach(_ edge: Edge) -> Update {
    var update = Update()
    let moving = movingRows
    switch edge {
    case .end:
      let frameBottom = position + moving.upperBound
      let bottom = max(moving.upperBound, frameBottom)
      // Stitching stopped short of the latest frame (the limit), or already holds content
      // beyond an elastic overshoot past it: its end is not the image's.
      guard !reachedEnd, hi >= frameBottom, hi - frameBottom <= resumeMargin else { return update }
      reachedEnd = true
      endPosition = position
      if let strips = stripsBelow, strips.upperBound > bottom {
        stripsBelow = strips.lowerBound < bottom ? strips.lowerBound..<bottom : nil
        if stripsBelow == nil { seams.below = nil }
        update.keepBefore = bottom
        if high.position > position { high = current }
        if let prev = previous, prev.position > position { previous = nil }
        waypoints.removeAll { $0.position > position }
      }
      offersTail = fits(geometry.tailRows.count)
    case .start:
      let frameTop = position + moving.lowerBound
      let top = min(moving.lowerBound, frameTop)
      guard !reachedStart, lo <= frameTop, frameTop - lo <= resumeMargin else { return update }
      reachedStart = true
      startPosition = position
      if let strips = stripsAbove, strips.lowerBound < top {
        stripsAbove = strips.upperBound > top ? top..<strips.upperBound : nil
        if stripsAbove == nil { seams.above = nil }
        update.keepFrom = top
        if low.position < position { low = current }
        if let prev = previous, prev.position < position { previous = nil }
        waypoints.removeAll { $0.position < position }
      }
      offersHead = fits(geometry.headRows.count)
    }
    update.reached = edge
    return update
  }

  /// Up to `wanted` rows the image still has room for; the limit is reached when it has fewer.
  private mutating func room(for wanted: Int) -> Int {
    let rows = min(wanted, max(0, geometry.maxRows - imageRows))
    if rows < wanted { reachedLimit = true }
    return rows
  }

  /// Whether `count` rows, some, would fit the image as it stands.
  func fits(_ count: Int) -> Bool {
    !geometry.usesWindowColumn && count > 0 && imageRows + count <= geometry.maxRows
  }

  /// Keeps interior reference frames spaced across the stitched range so fast manual scrolling
  /// can match anywhere inside `[lo, hi]` instead of stalling until ``low`` or ``high``.
  mutating func recordWaypoint(_ frame: Reference) {
    let stride = max(LongScreenshotMatcher.minimumOverlap * 2, movingRows.count / 2)
    guard !waypoints.contains(where: { abs($0.position - frame.position) < stride })
    else { return }
    // The low/high references live separately. Bound interior history by actual
    // signature size, so a tall Retina viewport cannot retain hundreds of large indices.
    let size = frame.storageBytes
    guard size <= Self.waypointBudget else { return }
    var bytes = waypoints.reduce(size) { $0 + $1.storageBytes }
    while waypoints.count >= Self.maxWaypoints || bytes > Self.waypointBudget {
      bytes -= waypoints.removeFirst().storageBytes
    }
    waypoints.append(frame)
  }

  func fallbackCandidates(at time: Double) -> [Reference] {
    var result: [Reference] = []
    var seen: Set<Int> = [current.position]
    if let previous, seen.insert(previous.position).inserted {
      result.append(previous)
    }
    let request = edges.recentRequest(at: time)
    var pool: [Reference] = []
    for ref in waypoints + [high, low] where seen.insert(ref.position).inserted {
      pool.append(ref)
    }
    if request?.auto == true, lost == nil, drift == nil {
      let window = matchWindowRows
      let nearby = pool.filter { abs($0.position - position) <= window }
        .sorted { abs($0.position - position) < abs($1.position - position) }
      result.append(contentsOf: nearby.prefix(Self.maxFallbackChecks))
      return result
    }
    let margin = resumeMargin
    let ordered: [Reference]
    switch request?.direction {
    case .down where request?.auto == false:
      let forward = pool.filter { $0.position >= position - margin }
        .sorted { abs($0.position - position) < abs($1.position - position) }
      let backward = pool.filter { $0.position < position - margin }
        .sorted { abs($0.position - position) < abs($1.position - position) }
      ordered = forward + backward
    case .up where request?.auto == false:
      let anchor = (lost ?? drift?.heading) == .down ? max(position, high.position) : position
      let upward = pool.filter { $0.position <= anchor + margin }
        .sorted { abs($0.position - anchor) < abs($1.position - anchor) }
      let downward = pool.filter { $0.position > anchor + margin }
        .sorted { abs($0.position - position) < abs($1.position - position) }
      ordered = upward + downward
    default:
      ordered = pool.sorted { abs($0.position - position) < abs($1.position - position) }
    }
    result.append(contentsOf: ordered.prefix(Self.maxFallbackChecks))
    for boundary in [high, low]
    where !result.contains(where: { $0.position == boundary.position })
      && boundary.position != current.position
    {
      result.append(boundary)
    }
    return result
  }
}

extension LongScreenshotStitch.Update {
  func merged(with other: Self) -> Self {
    var merged = self
    merged.above = merged.above ?? other.above
    merged.below = merged.below ?? other.below
    merged.previousAbove = merged.previousAbove ?? other.previousAbove
    merged.previousBelow = merged.previousBelow ?? other.previousBelow
    merged.keepFrom = other.keepFrom ?? merged.keepFrom
    merged.keepBefore = other.keepBefore ?? merged.keepBefore
    merged.reached = other.reached ?? merged.reached
    merged.dropsHead = merged.dropsHead || other.dropsHead
    merged.dropsTail = merged.dropsTail || other.dropsTail
    return merged
  }
}
