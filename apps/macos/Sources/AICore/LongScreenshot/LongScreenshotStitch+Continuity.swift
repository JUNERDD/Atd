import Foundation

extension LongScreenshotStitch {
  /// A gap in observation is a property of the frame stream. Scrollbar
  /// drags can change the entire viewport without a single wheel event.
  var needsRelocation: Bool {
    pendingMotion != nil || lost != nil || drift != nil || clamp.lastUnmatched != nil
      || missingCoverage
  }

  /// Measure the complete ordered overlap before considering individual
  /// feature votes. A longer approximate match can be a different card
  /// that differs only in its date. Use the same rule for the whole
  /// scrolling region and for a selection with no surrounding context.
  func continuousMatch(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature? = nil, at time: Double
  ) -> FrameMatch? {
    guard !needsRelocation else { return nil }
    let source = area ?? frame
    guard let prior = area == nil ? current.signature : current.area else { return nil }
    let mask = area == nil ? applied : areaApplied
    let motion = edges.motion(at: time)
    let direction = edges.recentRequest(at: time)?.direction ?? motion ?? .down
    let offset = LongScreenshotMatcher.orderedOffset(
      source, after: prior, known: mask, preferred: direction, continuing: motion == direction,
      compatible: { dy in
        corroborates(frame, area: area, from: current, offset: dy, exact: true)
      },
      corroborated: { dy in
        edges.corroborates(CGFloat(dy) / geometry.scale, at: time)
      })
    guard let offset else { return nil }
    let parts = LongScreenshotStatics.detect(source, prior, offset: offset, known: mask)
    return FrameMatch(
      outcome: .moved(offset: offset, statics: parts), reference: current,
      source: area == nil ? .sequence : .area, ordered: true)
  }

  /// An uncorroborated exact sequence needs to cover a meaningful part
  /// of the viewport. Extrapolation past 90% needs independent evidence
  /// to distinguish a recurring heading from real motion.
  func supportsSparseEdge(offset: Int) -> Bool {
    abs(offset) * 10 <= movingRows.count * 9
  }

  /// Locate the viewport first. Only a displacement with a continuous path
  /// from the committed edge may extend the document.
  func validated(
    _ proposal: FrameMatch, frame: LongScreenshotSignature, area: LongScreenshotSignature?,
    at time: Double
  ) -> FrameMatch {
    guard let target = proposal.target, proposal.rejection == nil else { return proposal }
    let historical = proposal.reference.frameID != current.frameID
    let growing = target < low.position || target > high.position
    // When a comparison actually broke, another copy of a card farther
    // along the same flick cannot bridge the missing page. This holds even
    // when delivery takes longer than the wheel-event retention interval.
    let request = edges.recentRequest(at: time)
    if missingCoverage {
      // A complete recorded viewport can re-establish a lost origin.
      // Without a new observation of motion, do not splice a different
      // episode into a plausible interior copy of the same template.
      // On re-entry the last confirmed position is no longer the origin
      // of the gesture. A reversal counts only while it is still directed
      // back towards the known viewport, never for a later forward burst.
      let returning =
        reversedWhileUnmatched && request != nil
        && request?.direction == (lost ?? drift?.heading)?.opposite
      guard coversView(frame, area: area, at: target),
        target == position || returning
          || request?.direction == (target > position ? .down : .up)
          || recordedView(frame, area: area)?.position == target
      else { return proposal.rejected(.gap) }
    } else if !growing, historical || request == nil && !proposal.ordered,
      target != position, !coversView(frame, area: area, at: target)
    {
      return proposal.rejected(.inconsistent)
    }
    if historical && growing && request == nil,
      !corroborates(
        frame, area: area, from: proposal.reference,
        offset: target - proposal.reference.position, exact: true)
    {
      return proposal.rejected(.inconsistent)
    }
    let pending = (request?.pendingPoints ?? 0) * geometry.scale
    let window = CGFloat(coverage(of: proposal))
    let possibleGap = pending >= window
    // A historical fragment cannot replace a contradictory full view.
    if missingCoverage || possibleGap, !reversedWhileUnmatched, target == position,
      !LongScreenshotMatcher.coincides(frame, current.signature, offset: 0, known: applied)
    {
      return proposal.rejected(.gap)
    }
    if let request, request.auto {
      guard
        allowsAuto(
          from: proposal.reference, target: target, historical: historical,
          direction: request.direction, age: request.age)
      else { return proposal.rejected(.direction) }
    } else if historical || possibleGap || missingCoverage {
      // Adjacent views can oppose the wheel during an inertial reversal.
      guard manualTargets(at: time).contains(target) else { return proposal.rejected(.direction) }
    }
    guard case .moved(let offset, let mask) = proposal.outcome else { return proposal }
    let heading: LongScreenshotDirection = offset > 0 ? .down : .up
    let consistent = request?.direction == heading || edges.motion(at: time) == heading
    // Apply the same re-localisation proof to every reference, including
    // interior history. A repeated heading spans columns, but cannot
    // explain independently matching details at different heights.
    let short = (proposal.overlapRows ?? 0) < abs(offset)
    // Once the column is known to move with the selection, a partial
    // card cannot override a contradictory full view, even inside history.
    if !geometry.usesWindowColumn || areaStatics != nil,
      proposal.source != .area, let area, let prior = proposal.reference.area,
      !LongScreenshotMatcher.coincides(area, prior, offset: offset, known: areaApplied)
    {
      return proposal.rejected(.inconsistent)
    }
    // A short adjacent overlap may take us back to a complete view
    // already recorded at this position. Verify it against that view.
    let supportedEdge =
      (proposal.ordered && proposal.source == .area)
      || (proposal.source == .sequence
        && (supportsSparseEdge(offset: offset)
          || (!growing && recordedView(frame, area: area)?.position == target)))
    // Large queued input is common at native cadence. An exact visual
    // match may account for a prefix of that input, never a whole missing
    // viewport just because another copy of a card happens to fit.
    let boundary = edges.corroborates(CGFloat(target - position) / geometry.scale, at: time)
    let unmatched = pending - CGFloat(abs(target - position))
    let oversized =
      possibleGap && growing && request?.auto == false && !boundary
      && (unmatched >= window || edges.tracksInput(at: time))
    let needsVerticalProof =
      needsRelocation || (short && !consistent && !supportedEdge && !proposal.ordered)
    let needsDetails = short && !consistent && !supportedEdge
    guard oversized || needsVerticalProof || needsDetails || (possibleGap && !proposal.ordered)
    else {
      return proposal
    }
    let source = proposal.source == .area ? area : frame
    let prior = proposal.source == .area ? proposal.reference.area : proposal.reference.signature
    guard let source, let prior else { return proposal.rejected(.ambiguous) }
    if oversized {
      // Some apps scale or clip an entire burst. In the absence of a
      // matching input boundary require a previously observed page with
      // independent, non-repeating details across the seam.
      guard scrolled, !edges.tracksInput(at: time),
        proposal.ordered
          || LongScreenshotMatcher.coincides(
            source, prior, offset: offset, known: mask),
        LongScreenshotMatcher.distinguishesPage(
          source, prior, offset: offset, known: mask)
      else { return proposal.rejected(.gap) }
    }
    guard
      LongScreenshotMatcher.spansDetails(
        source, prior, offset: offset, known: mask, acrossRows: needsVerticalProof)
    else { return proposal.rejected(.ambiguous) }
    return proposal
  }

  /// Unverified rows outside a selection cannot enlarge its trusted reach.
  func coverage(of proposal: FrameMatch) -> Int {
    geometry.usesWindowColumn && proposal.source != .area ? movingRows.count : matchWindowRows
  }

  /// An unanswered flick never authorizes a jump to the other end of
  /// the document. After a genuine reversal the first overlapping frame
  /// may be on either side of the last trustworthy coordinate.
  func manualTargets(at time: Double) -> ClosedRange<Int> {
    guard !reversedWhileUnmatched, let request = edges.recentRequest(at: time), !request.auto,
      max(request.pendingPoints, request.burstPoints) >= LongScreenshotEdges.userDistance
    else { return Int.min...Int.max }
    return request.direction == .down ? position...Int.max : Int.min...position
  }

  private func allowsAuto(
    from end: Reference, target: Int, historical: Bool, direction: LongScreenshotDirection,
    age: Double
  ) -> Bool {
    let delta = target - position
    if !historical {
      guard lost == nil, drift == nil, direction == .down, age < 0.35 else { return true }
      let maxBounce = max(
        LongScreenshotMatcher.minimumOverlap, Int((36 * geometry.scale).rounded(.up)))
      return delta >= -maxBounce
    }
    let margin = resumeMargin
    let window = matchWindowRows
    switch direction {
    case .down:
      if delta < ((lost == nil && drift == nil) ? 0 : -margin) { return false }
    case .up:
      if delta > window { return false }
      if lost == nil, drift == nil, delta > margin { return false }
    }
    guard end.position != previous?.position else { return true }
    if lost == nil, drift == nil {
      return direction == .down
        ? (delta >= 0 && delta <= window)
        : abs(delta) <= margin
    }
    if (lost ?? drift?.heading) != .up, end.position == low.position,
      end.position != high.position
    {
      return false
    }
    return abs(delta) <= window * 2
  }

  /// Unlike an AX scroll area the window can contain unrelated panes.
  /// Require exact agreement throughout the moving overlap, with motion
  /// witnessed inside the selection. If the overlap misses the selection
  /// or only touches a blank edge, require a second source of evidence.
  func windowMotion(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature, from ref: Reference,
    ordered: FrameMatch?, at time: Double?
  ) -> FrameMatch? {
    guard let prior = ref.area else { return nil }
    let outcome =
      ordered?.outcome
      ?? LongScreenshotMatcher.evaluate(area, to: prior, known: areaApplied).outcome
    guard case .moved(let offset, let mask) = outcome,
      LongScreenshotMatcher.coincides(area, prior, offset: offset, known: mask)
    else { return nil }
    let region = LongScreenshotMatcher.movingRegion(rows: area.rows, known: mask)
    let columns = LongScreenshotMatcher.movingSegments(
      segments: area.segments, columns: area.columns.count, known: mask)
    let head = geometry.headRows.count
    let band = (head..<(head + bandHeight)).clamped(to: region)
    let needed = LongScreenshotMatcher.minimumEvidenceRows
    var changed = 0
    var witnessed = 0
    for row in band {
      guard columns.contains(where: { area.cell(row, $0) != prior.cell(row, $0) }) else { continue }
      changed += 1
      if region.contains(row + offset) || region.contains(row - offset) {
        witnessed += 1
        if witnessed >= needed { break }
      }
    }
    guard changed >= needed, corroborates(frame, area: area, from: ref, offset: offset) else {
      return nil
    }
    if witnessed < needed {
      guard let time, !needsRelocation else { return nil }
      let requested = edges.corroborates(CGFloat(offset) / geometry.scale, at: time)
      let continuing = areaStatics != nil && edges.motion(at: time) == (offset > 0 ? .down : .up)
      let structured =
        ordered != nil
        && LongScreenshotMatcher.hasStructure(area, offset: offset, known: mask)
      if !requested && !continuing {
        // A scrollbar can cross the entire selection before the first
        // wheel event. Verify separate textured blocks of the selected
        // columns using their luminance, independently of the row hashes.
        guard structured, let profile = frame.profile, let original = ref.signature.profile,
          profile.compare(
            to: original, offset: offset,
            region: (region.lowerBound - head)..<(region.upperBound - head),
            columns: profile.columns(excluding: applied, pixels: frame.columns.count)) == .verified
        else { return nil }
      } else if !(ordered != nil && requested) && !structured
        && !LongScreenshotMatcher.spansDetails(
          area, prior, offset: offset, known: mask)
      {
        return nil
      }
    }
    return ordered ?? FrameMatch(outcome: outcome, reference: ref, source: .area)
  }

  /// A precise revisit has stronger evidence than any partial card at the
  /// growing end. Resolve the whole viewport before searching for overlaps.
  /// Equal copies at distinct positions are not a unique location.
  private func recordedView(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature?
  ) -> Reference? {
    var found: Reference?
    func inspect(_ ref: Reference) -> Bool {
      guard ref.position != found?.position, ref.signature.cells == frame.cells,
        ref.area?.cells == area?.cells
      else { return true }
      guard found == nil else { return false }
      found = ref
      return true
    }
    guard inspect(current), inspect(low), inspect(high), previous.map(inspect) ?? true,
      waypoints.allSatisfy(inspect), let reference = found, reference.position != position,
      reference.position + movingRows.lowerBound >= lo,
      reference.position + movingRows.upperBound <= hi,
      frame.texture(excluding: applied) == .detailed
        || area?.texture(excluding: areaApplied) == .detailed
    else { return nil }
    return reference
  }

  func revisit(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature?,
    at time: Double
  ) -> FrameMatch? {
    guard let reference = recordedView(frame, area: area) else { return nil }
    let exact = FrameMatch(
      outcome: .still, reference: reference, source: area == nil ? .band : .area)
    let match = validated(exact, frame: frame, area: area, at: time)
    return match.rejection == nil ? match : nil
  }
}
