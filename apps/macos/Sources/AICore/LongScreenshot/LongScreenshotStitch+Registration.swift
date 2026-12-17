import Foundation

extension LongScreenshotStitch {
  public enum MatchSource: String, Sendable {
    case area, band, sequence, correlation
  }

  public enum Seam: String, Sendable {
    case unchecked, inside, verified, exact, area, shared, insufficient, conflict
  }

  public enum Rejection: String, CaseIterable, Sendable {
    case untextured, unmatched, ambiguous, direction, inconsistent, seam, gap
  }

  /// Scalar information only. Never pass references, signatures or pixel data to diagnostics.
  public struct Decision: Sendable {
    public typealias Attempt = (source: MatchSource, target: Int?, rejection: Rejection?)
    public let source: MatchSource
    public let referenceID: Int
    public let referencePosition: Int
    public let target: Int?
    public let historical: Bool
    public let tracked: Bool
    public let direct: Attempt?
    public let pendingPoints: CGFloat
    public let windowRows: Int
    public let overlapRows: Int?
    public let missingCoverage: Bool
    public internal(set) var seam = Seam.unchecked
    public internal(set) var rejection: Rejection?
    public internal(set) var competingTarget: Int?
  }

  struct FrameMatch {
    let outcome: LongScreenshotMatcher.Outcome
    let reference: Reference
    let source: MatchSource
    var ordered = false
    var bandParts: LongScreenshotMatcher.Static?
    var reanchoredStill = false
    var rejection: Rejection?
    var competingTarget: Int?
    var direct: Decision.Attempt?
    var target: Int? {
      switch outcome {
      case .moved(let offset, _): reference.position + offset
      case .still: reference.position
      case .unmatched: nil
      }
    }

    var overlapRows: Int? {
      guard case .moved(let offset, let mask) = outcome else { return nil }
      let rows = source == .area ? reference.area?.rows : reference.signature.rows
      guard let rows else { return nil }
      let region = LongScreenshotMatcher.movingRegion(rows: rows, known: mask)
      return max(0, region.count - abs(offset))
    }

    func rejected(_ reason: Rejection, competingTarget: Int? = nil) -> Self {
      var copy = self
      copy.rejection = reason
      copy.competingTarget = competingTarget
      return copy
    }
  }

  /// Registration proposes a coordinate independently of where the next strip
  /// can be cut. The newest observed frame can still measure motion while the
  /// last frame that owns pixels remains the anchor for the document.
  func matchFrame(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature?, at time: Double
  ) -> FrameMatch {
    let adjacent = pendingMotion.map { proposal(frame, area: area, from: $0) }
    let primary = proposal(frame, area: area, from: current, directAt: time)
    if primary.outcome == .still, primary.rejection == nil,
      let boundary = reanchorBoundaryIfStill(frame: frame, area: area, at: time)
    {
      return boundary
    }

    let direct = validated(primary, frame: frame, area: area, at: time)
    // Agreement with the adjacent measurement also closes a short tracking
    // interruption. Don't scan the entire document for another repeated card.
    let confirmed = adjacent.map { $0.rejection == nil && $0.target == direct.target } ?? false
    if direct.rejection == nil, direct.source != .correlation,
      !needsRelocation || (confirmed && lost == nil)
    {
      return direct
    }
    if var known = revisit(frame, area: area, at: time) {
      known.direct = (direct.source, direct.target, direct.rejection)
      return known
    }
    var accepted: FrameMatch? = direct.rejection == nil ? direct : nil
    var failure = direct
    var areaChecks = 0
    let targets = manualTargets(at: time)
    let reach = max(0, max(frame.rows, area?.rows ?? 0) - LongScreenshotMatcher.minimumEvidenceRows)
    for ref in fallbackCandidates(at: time) {
      // Skip this reference only if no provable displacement can reach an allowed target.
      guard targets.overlaps((ref.position - reach)...(ref.position + reach)) else { continue }
      // On recovery, a distant match back inside the document can disprove a
      // plausible extension. Only restrict the search once no growth is proposed.
      if let target = accepted?.target, (low.position...high.position).contains(target),
        abs(target - ref.position) >= matchWindowRows
      {
        continue
      }
      let priority =
        ref.position == previous?.position || ref.position == high.position
        || ref.position == low.position
      let extended = priority || areaChecks < Self.maxAreaFallbackChecks
      if !priority && !frame.sharesFeatures(with: ref.signature) {
        guard extended, let area, let prior = ref.area, area.sharesFeatures(with: prior)
        else { continue }
      }
      if !priority && extended { areaChecks += 1 }
      let next = proposal(frame, area: extended ? area : nil, from: ref)
      var candidate = validated(next, frame: frame, area: area, at: time)
      // Preserve the original failure when a history match becomes the
      // reported result. A distant reference is not the previous frame.
      candidate.direct = (direct.source, direct.target, direct.rejection)
      if let reason = candidate.rejection {
        if failure.rejection == .unmatched && reason == .ambiguous {
          failure = candidate
        }
        continue
      }
      if let accepted {
        guard
          accepted.target == candidate.target
            || sameInteriorPeak(accepted, candidate, frame: frame)
        else { return candidate.rejected(.inconsistent, competingTarget: accepted.target) }
      } else {
        accepted = candidate
      }
    }
    if let accepted { return accepted }
    // A chain of displacements is only a hypothesis. It must reconnect to
    // stored pixels before it can advance either the viewport or the image.
    guard var adjacent, adjacent.rejection == nil, adjacent.target != nil,
      failure.rejection == .unmatched || failure.rejection == .untextured
    else { return failure }
    adjacent = validated(adjacent, frame: frame, area: area, at: time)
    adjacent.direct = (direct.source, direct.target, direct.rejection)
    return adjacent
  }

  /// During recovery, independent references can quantize a repainted page
  /// a pixel apart. Keep the preferred position only if the other reference
  /// also verifies it in the selected columns. Never merge distinct peaks or
  /// use this tolerance for a candidate that would write even one new row.
  private func sameInteriorPeak(
    _ preferred: FrameMatch, _ other: FrameMatch, frame: LongScreenshotSignature
  ) -> Bool {
    guard let target = preferred.target, let alternate = other.target,
      min(target, alternate) + movingRows.lowerBound >= lo,
      max(target, alternate) + movingRows.upperBound <= hi,
      abs(target - alternate) <= LongScreenshotMatcher.peakWidth,
      let profile = frame.profile, let reference = other.reference.signature.profile
    else { return false }
    let offset = target - other.reference.position
    let moving = movingRows
    let shared = (moving.lowerBound - offset)..<(moving.upperBound - offset)
    return profile.compare(
      to: reference, offset: offset, region: moving.clamped(to: shared),
      columns: profile.columns(excluding: applied, pixels: frame.columns.count)) == .verified
  }

  /// Measure fixed parts only from pairs whose displacement actually verified.
  /// Apply the same tentative mask to seam validation and to the eventual write.
  func withMatchedStatics(_ match: FrameMatch) -> Self {
    guard case .moved(_, let parts) = match.outcome else { return self }
    var next = self
    if match.source == .area {
      next.adoptArea(parts)
      if let band = match.bandParts { next.adopt(band) }
    } else {
      next.adopt(parts)
    }
    return next
  }

  /// A short overlap alone cannot identify which copy of a repeated template
  /// we saw. A proposed document position must also fit the stored observation
  /// that covers the largest part of it, even when no new pixels would be written.
  func corroborates(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature?, from ref: Reference,
    offset: Int, exact: Bool = false
  ) -> Bool {
    let target = ref.position + offset
    guard let nearest = nearestReference(to: target, closerThan: abs(offset)) else { return true }
    let delta = target - nearest.position
    let check = exact ? LongScreenshotMatcher.coincides : LongScreenshotMatcher.agrees
    if let area, let prior = nearest.area {
      return check(area, prior, delta, areaApplied)
    }
    return check(frame, nearest.signature, delta, applied)
  }

  private func nearestReference(to target: Int, closerThan distance: Int) -> Reference? {
    var best: Reference?
    var remaining = distance
    func consider(_ ref: Reference) {
      let d = abs(target - ref.position)
      if d < remaining {
        best = ref
        remaining = d
      }
    }
    consider(current)
    consider(low)
    consider(high)
    if let previous { consider(previous) }
    // The outermost reference always has the greatest overlap beyond an edge.
    if target > low.position && target < high.position {
      for ref in waypoints { consider(ref) }
    }
    return best
  }

  private func proposal(
    _ frame: LongScreenshotSignature, area observed: LongScreenshotSignature?, from ref: Reference,
    directAt time: Double? = nil
  ) -> FrameMatch {
    var area = observed
    if let observed {
      let ordered = time.flatMap { continuousMatch(frame, area: observed, at: $0) }
      if geometry.usesWindowColumn {
        if let match = windowMotion(frame, area: observed, from: ref, ordered: ordered, at: time) {
          return match
        }
        area = nil
      } else if let ordered {
        return ordered
      }
    }
    if area == nil, let time, let match = continuousMatch(frame, at: time) { return match }
    var outer: LongScreenshotMatcher.Evaluation?
    if let area, let previous = ref.area {
      let estimate = LongScreenshotMatcher.evaluate(area, to: previous, known: areaApplied) {
        offset in
        corroborates(frame, area: area, from: ref, offset: offset)
      }
      outer = estimate
      // A displacement beyond the selection cannot be checked within the band.
      if case .moved(let offset, _) = estimate.outcome,
        abs(offset) > movingRows.count - LongScreenshotMatcher.minimumOverlap
      {
        return exact(estimate, from: ref, source: .area)
      }
    }
    let band = LongScreenshotMatcher.evaluate(frame, to: ref.signature, known: applied) { offset in
      corroborates(frame, area: area, from: ref, offset: offset)
    }
    if let outer, case .moved(let offset, _) = outer.outcome {
      var candidate = exact(outer, from: ref, source: .area)
      // Equal-looking cards can be stationary or repeat at several offsets
      // inside the band. Trust the wider measurement only if the selected
      // pixels also coincide at its offset.
      switch band.outcome {
      case .moved(let other, let parts) where other == offset:
        candidate.bandParts = parts
      case .unmatched: break
      case .still, .moved:
        if !LongScreenshotMatcher.coincides(frame, ref.signature, offset: offset, known: applied) {
          return exact(band, from: ref, source: .band).rejected(
            .inconsistent, competingTarget: candidate.target)
        }
      }
      return candidate
    }
    if case .moved(let offset, _) = band.outcome {
      let result = exact(band, from: ref, source: .band)
      if let area, let previous = ref.area, outer?.outcome != .still,
        !LongScreenshotMatcher.proof(area, previous, offset: offset, known: areaApplied).valid
      {
        return result.rejected(.inconsistent)
      }
      return result
    }
    if band.ambiguous || outer?.ambiguous == true {
      return exact(band, from: ref, source: .band).rejected(.ambiguous)
    }
    if band.outcome == .still {
      return FrameMatch(outcome: .still, reference: ref, source: .band)
    }
    let blank = frame.texture(excluding: applied) == .blank
    if blank && outer?.outcome == .still {
      return FrameMatch(outcome: .still, reference: ref, source: .area)
    }
    if time != nil, let profile = frame.profile, let prior = ref.signature.profile,
      let offset = profile.translation(
        from: prior, region: movingRows,
        columns: profile.columns(excluding: applied, pixels: frame.columns.count))
    {
      if offset == 0 {
        // A profile describes layout, not identity. After a jump, a repeated
        // card must not clear the gap on the strength of its row averages.
        let still = FrameMatch(outcome: .still, reference: ref, source: .correlation)
        return missingCoverage || lost != nil ? still.rejected(.ambiguous) : still
      }
      let parts = LongScreenshotStatics.detect(frame, ref.signature, offset: offset, known: applied)
      return FrameMatch(
        outcome: .moved(offset: offset, statics: parts), reference: ref,
        source: .correlation)
    }
    let reason: Rejection = blank ? .untextured : .unmatched
    return exact(band, from: ref, source: .band).rejected(reason)
  }

  private func exact(
    _ result: LongScreenshotMatcher.Evaluation, from ref: Reference, source: MatchSource
  ) -> FrameMatch {
    var match = FrameMatch(outcome: result.outcome, reference: ref, source: source)
    if result.outcome == .unmatched { match.rejection = result.ambiguous ? .ambiguous : .unmatched }
    return match
  }
}
