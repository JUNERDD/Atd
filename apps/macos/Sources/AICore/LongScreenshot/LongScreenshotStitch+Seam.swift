import Foundation

extension LongScreenshotStitch {
  /// The last rows actually written at each end. A reference can move back into the
  /// document or repaint in place without changing these samples. Store no full frames.
  struct Seams: Sendable {
    static let capacity = 512
    var above: LongScreenshotProfile?
    var below: LongScreenshotProfile?

    mutating func record(
      _ update: Update, from frame: LongScreenshotSignature, at position: Int,
      previous: Reference, initial: LongScreenshotProfile?, moving: Range<Int>
    ) {
      if let rows = update.previousBelow {
        below = extend(
          below ?? initial, from: previous.signature.profile, rows: rows,
          at: previous.position, moving: moving, down: true)
      }
      if let rows = update.below {
        below = extend(
          below ?? initial, from: frame.profile, rows: rows,
          at: position, moving: moving, down: true)
      }
      if let rows = update.previousAbove {
        above = extend(
          above ?? initial, from: previous.signature.profile, rows: rows,
          at: previous.position, moving: moving, down: false)
      }
      if let rows = update.above {
        above = extend(
          above ?? initial, from: frame.profile, rows: rows,
          at: position, moving: moving, down: false)
      }
    }

    private func extend(
      _ old: LongScreenshotProfile?, from profile: LongScreenshotProfile?, rows: Range<Int>,
      at position: Int, moving: Range<Int>, down: Bool
    ) -> LongScreenshotProfile? {
      guard let profile, profile.rows.clamped(to: rows) == rows else { return nil }
      let width = profile.width
      let start = rows.lowerBound + position
      let end = rows.upperBound + position
      let keep = max(0, Self.capacity - rows.count)
      var prior: ArraySlice<UInt8> = []
      if keep > 0, let old, old.width == width {
        // Never borrow from the initial frame's pinned header or footer.
        let extent =
          down
          ? max(moving.lowerBound, start - keep)..<start
          : end..<min(moving.upperBound, end + keep)
        let span = old.rows.clamped(to: extent)
        if !span.isEmpty, down ? span.upperBound == start : span.lowerBound == end {
          prior = old.values(in: span)
        }
      }
      let added = profile.values(in: down ? rows.suffix(Self.capacity) : rows.prefix(Self.capacity))
      let range =
        down
        ? (end - (added.count + prior.count) / width)..<end
        : start..<(start + (added.count + prior.count) / width)
      var values = [UInt8]()
      values.reserveCapacity(added.count + prior.count)
      values.append(contentsOf: down ? prior : added)
      values.append(contentsOf: down ? added : prior)
      return LongScreenshotProfile(rows: range, width: width, samples: values)
    }
  }

  /// Select the cut once, after registration has resolved the coordinate.
  /// A provisional track cannot take the usual interior shortcut. Intersecting
  /// the document is not an independent observation of its location.
  func join(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature?,
    target: Int, match: FrameMatch, tracked: Bool, previousAreaPosition: Int?
  ) -> (evidence: Seam, cut: Int?) {
    let evidence = seam(for: frame, area: area, target: target, match: match)
    if tracked && evidence == .inside { return (.insufficient, nil) }
    guard evidence == .conflict || evidence == .insufficient else { return (evidence, nil) }

    // The selected rows may have repainted since we wrote them. The frame
    // that supplied the last pixel can extend uninterrupted beyond that edge.
    // Find a new join there, never change already committed pixels.
    let moving = movingRows
    let down = target + moving.upperBound > hi
    let boundary = down ? high : low
    let edge = down ? hi : lo
    let distance = target - boundary.position
    guard previousAreaPosition == boundary.position, current.frameID == boundary.frameID,
      boundary.position + (down ? moving.upperBound : moving.lowerBound) == edge,
      let area, let outer = boundary.area, let profile = frame.profile,
      let prior = boundary.signature.profile
    else { return (evidence, nil) }
    let available = areaMovingInBand
    let shared = (available.lowerBound - distance)..<(available.upperBound - distance)
    let added = down ? (edge - target)..<moving.upperBound : moving.lowerBound..<(edge - target)
    let outside =
      down ? added.lowerBound..<available.upperBound : available.lowerBound..<added.upperBound
    let overlap = outside.clamped(to: available).clamped(to: shared)
    let active = profile.movingColumns(
      in: profile.columns(excluding: applied, pixels: frame.columns.count),
      frame: frame, previous: boundary.signature)
    // Require a unique displacement across the native scroll area and
    // a continuous matching strip in the selected columns at that offset.
    guard
      let row = profile.cut(
        to: prior, offset: distance, region: overlap, adding: added, columns: active)
    else { return (evidence, nil) }
    if match.source != .area || match.reference.frameID != boundary.frameID {
      guard
        case .moved(let measured, _) = LongScreenshotMatcher.match(
          area, to: outer, known: areaApplied), measured == distance
      else { return (evidence, nil) }
    }
    return (.shared, target + row)
  }

  /// Check proposed document coordinates against the committed side, independently
  /// of which reference yielded the translation. Lack of overlap in a small selection
  /// can be bridged only by a verified larger-area match.
  private func seam(
    for frame: LongScreenshotSignature, area: LongScreenshotSignature?,
    target: Int, match: FrameMatch
  ) -> Seam {
    let reference = match.reference
    let moving = movingRows
    let down = target + moving.upperBound > hi
    guard down || target + moving.lowerBound < lo else { return .inside }
    let boundary = down ? high : low
    let distance = target - boundary.position
    let saved = (down ? seams.below : seams.above) ?? initialProfile
    if let profile = frame.profile, let saved {
      // Exclude a stationary sidebar from verification on the very first pair,
      // before two observations are available to crop it from the final layout.
      var mask = applied
      mask.left = leftSide.columns
      mask.right = rightSide.columns
      // Only the selected rows meet at a normal cut. A fixed toolbar outside
      // the selection must not veto their match. Include the surrounding rows
      // when they actually bridge a jump across the whole band.
      let available = area == nil ? moving : areaMovingInBand
      let committed = (lo - target)..<(hi - target)
      let selected = moving.clamped(to: committed)
      let bridging = selected.count < LongScreenshotMatcher.minimumOverlap
      let overlap = bridging ? available.clamped(to: committed) : selected
      let columns = profile.columns(excluding: mask, pixels: frame.columns.count)
      let active = profile.movingColumns(in: columns, frame: frame, previous: boundary.signature)
      let comparison = profile.compare(
        to: saved, offset: target, region: overlap, columns: active)
      switch comparison {
      case .verified: return .verified
      case .conflict: return .conflict
      case .insufficient: break
      }
      // If the last committed row and the new band do not meet, the strip
      // will use the previous frame's off-band rows. Check that overlap in the
      // selected columns too. A wider scroll container can move independently.
      if bridging, available != moving, let prior = boundary.signature.profile {
        let shared = (available.lowerBound - distance)..<(available.upperBound - distance)
        let region = available.clamped(to: shared)
        if profile.compare(to: prior, offset: distance, region: region, columns: active)
          == .conflict
        {
          return .conflict
        }
      }
    }
    // A short or sparse seam may have useful exact pixels that do not survive
    // horizontal downsampling. Recheck the proposed displacement at the edge.
    if distance != 0,
      LongScreenshotMatcher.proof(frame, boundary.signature, offset: distance, known: applied).valid
        || (reference.position != boundary.position
          && LongScreenshotMatcher.hasCommonRun(
            frame, boundary.signature, offset: distance, known: applied))
    {
      return .exact
    }
    // A full ordered overlap can be unique even when no individual
    // cell is unique. It must still coincide with the strip's owner.
    if match.ordered, reference.frameID == boundary.frameID {
      if match.source == .area, let area, let edge = boundary.area,
        LongScreenshotMatcher.coincides(area, edge, offset: distance, known: areaApplied)
      {
        return .area
      }
      if match.source == .sequence,
        LongScreenshotMatcher.coincides(
          frame, boundary.signature, offset: distance, known: applied)
      {
        return .exact
      }
    }
    if let area, let edge = boundary.area, distance != 0,
      LongScreenshotMatcher.proof(area, edge, offset: distance, known: areaApplied).valid
    {
      return .area
    }
    return .insufficient
  }
}

extension LongScreenshotProfile {
  /// Cut in the middle of a continuous match. A blank margin or a stationary
  /// toolbar must not excuse conflicting content at the original edge.
  fileprivate func cut(
    to prior: Self, offset: Int, region: Range<Int>, adding: Range<Int>, columns: [Int]
  ) -> Int? {
    guard width == prior.width, !columns.isEmpty else { return nil }
    let shared = (prior.rows.lowerBound - offset)..<(prior.rows.upperBound - offset)
    let overlap = region.clamped(to: rows).clamped(to: shared)
    guard overlap.count >= LongScreenshotMatcher.minimumOverlap else { return nil }
    var start = overlap.lowerBound
    var longest = start..<start
    for row in overlap {
      let a = (row - rows.lowerBound) * width
      let b = (row + offset - prior.rows.lowerBound) * width
      var index = 0
      while index < columns.count, samples[a + columns[index]] == prior.samples[b + columns[index]]
      {
        index += 1
      }
      if index < columns.count {
        start = row + 1
      } else if row + 1 - start > longest.count, start < adding.upperBound, row >= adding.lowerBound
      {
        longest = start..<(row + 1)
      }
    }
    guard compare(to: prior, offset: offset, region: longest, columns: columns) == .verified,
      compare(to: prior, offset: 0, region: longest, columns: columns) == .conflict
    else { return nil }
    // A feature just beyond a blank band can verify the shift. The pixels
    // written still end at the selection, even when more rows were measured.
    let inside = longest.clamped(to: adding)
    guard !inside.isEmpty else { return nil }
    return inside.lowerBound + inside.count / 2
  }

  /// A pinned pane can sit inside the selection. Match the exact column
  /// fingerprints over the entire band, not just a coincidentally blank
  /// or repeating patch at the join. Resampling mixes each pane's boundary
  /// into the neighboring luma sample on either side.
  fileprivate func movingColumns(
    in columns: Range<Int>, frame: LongScreenshotSignature, previous: LongScreenshotSignature
  ) -> [Int] {
    let pixels = frame.columns.count
    guard pixels == previous.columns.count else { return Array(columns) }
    var fixed = IndexSet()
    for col in columns {
      let span = LongScreenshotSignature.segmentColumns(col, of: width, columns: pixels)
      if frame.columns[span].elementsEqual(previous.columns[span]),
        frame.columnsInformative[span].contains(true)
      {
        fixed.insert(integersIn: max(0, col - 1)...(col + 1))
      }
    }
    return columns.filter { !fixed.contains($0) }
  }

  fileprivate func values(in range: Range<Int>) -> ArraySlice<UInt8> {
    let start = (range.lowerBound - rows.lowerBound) * width
    return samples[start..<(start + range.count * width)]
  }
}

extension LongScreenshotMatcher {
  /// A prior, independently matched frame can bridge a local repaint at the edge.
  /// Require a continuous majority of the overlap with real changing features,
  /// not an isolated repeated icon or stationary background.
  static func hasCommonRun(
    _ frame: LongScreenshotSignature, _ reference: LongScreenshotSignature, offset: Int,
    known: Static
  ) -> Bool {
    guard frame.rows == reference.rows, frame.segments == reference.segments else { return false }
    let region = movingRegion(rows: frame.rows, known: known)
    let overlap = region.clamped(to: (region.lowerBound - offset)..<(region.upperBound - offset))
    let required = max(minimumOverlap, overlap.count / 2 + 1)
    guard overlap.count >= required else { return false }
    let columns = movingSegments(
      segments: frame.segments, columns: frame.columns.count, known: known)
    var run = 0
    for row in overlap {
      var changed = 0
      var agreeing = 0
      for col in columns
      where frame.isInformative(row, col) || reference.isInformative(row + offset, col) {
        let value = frame.cell(row, col)
        guard value != reference.cell(row, col) else { continue }
        changed += 1
        if value == reference.cell(row + offset, col) { agreeing += 1 }
      }
      run = changed > 0 && agreeing * 4 >= changed * 3 ? run + 1 : 0
      if run >= required { return true }
    }
    return false
  }
}
