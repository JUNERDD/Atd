import CoreGraphics
import Foundation

extension LongScreenshotStitch {
  /// Evidence that the current viewport has moved beyond a verified
  /// seam. A repaint alone must not invalidate an otherwise complete image.
  public struct Gap: Sendable {
    let frame: LongScreenshotSignature
    let area: LongScreenshotSignature?
    var request: LongScreenshotDirection?
    var entering: LongScreenshotDirection?
    var measured = 0
    var changes = 0
    var beyondWindow = false

    // The direction can corroborate motion, never supply missing rows.
    var direction: LongScreenshotDirection? {
      if let request { return request }
      if measured == 0 { return entering }
      return measured > 0 ? .down : .up
    }

    public var hasMotion: Bool {
      if request != nil { return true }
      // A scrollbar drag often has no direction hint and can present
      // only non-overlapping views. Several different unresolved frames
      // cannot be exported as though the page had stayed where it was.
      return changes >= 3 || (changes >= 2 && measured != 0)
    }
  }

  /// A scrollbar drag need not deliver any wheel event.
  func unresolved(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature?, at time: Double,
    windowRows: Int
  ) -> Gap? {
    let previous = gap
    guard lastDecision?.rejection != nil, !reachedLimit, !clamp.atEnd else { return nil }
    if let previous,
      LongScreenshotMatcher.coincides(frame, previous.frame, offset: 0, known: applied)
    {
      guard let context = previous.area, let area else { return previous }
      if LongScreenshotMatcher.coincides(area, context, offset: 0, known: areaApplied) {
        return previous
      }
    }
    // Only a scroll area or a column already seen moving with the band
    // may be used to distinguish a repaint from another displacement.
    let context = current.area != nil && (!geometry.usesWindowColumn || areaStatics != nil)
    var gap = Gap(frame: frame, area: context ? area : nil)
    gap.beyondWindow = previous?.beyondWindow ?? false
    gap.request = previous?.request
    gap.changes = (previous?.changes ?? 0) + 1
    gap.entering = previous?.entering ?? edges.motion(at: time)
    gap.measured = previous?.measured ?? 0
    if let input = edges.recentRequest(at: time), !input.auto,
      input.pendingPoints * geometry.scale >= CGFloat(movingRows.count) / 2
    {
      gap.request = input.direction
      if input.pendingPoints * geometry.scale >= CGFloat(windowRows) {
        gap.beyondWindow = true
      }
    }
    guard gap.request == nil else { return gap }
    let reference = previous?.frame ?? current.signature
    if let dy = LongScreenshotMatcher.orderedOffset(
      frame, after: reference, known: applied, preferred: gap.direction ?? .down,
      corroborated: { _ in false }),
      supportsSparseEdge(offset: dy)
        || LongScreenshotMatcher.spansDetails(frame, reference, offset: dy, known: applied)
    {
      gap.measured += dy
    }
    return gap
  }
  /// After a discontinuity, the new viewport must fit *both* sides of
  /// the proposed location. A heading in one past frame is not a rejoin.
  func coversView(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature?, at target: Int
  ) -> Bool {
    guard target >= low.position, target <= high.position else { return false }
    var before = low
    var after = high
    func consider(_ ref: Reference) {
      if ref.position <= target, ref.position > before.position { before = ref }
      if ref.position >= target, ref.position < after.position { after = ref }
    }
    consider(current)
    if let previous { consider(previous) }
    waypoints.forEach(consider)
    let useArea =
      area != nil && before.area != nil && after.area != nil
      && (!geometry.usesWindowColumn || areaStatics != nil)
    let mask = useArea ? areaApplied : applied
    guard let source = useArea ? area : frame,
      after.position - before.position
        <= LongScreenshotMatcher.movingRegion(
          rows: source.rows, known: mask
        ).count
    else { return false }
    func matches(_ ref: Reference) -> Bool {
      guard let prior = useArea ? ref.area : ref.signature else { return false }
      return LongScreenshotMatcher.coincides(
        source, prior, offset: target - ref.position, known: mask)
    }
    return matches(before) && (before.position == after.position || matches(after))
  }
}
