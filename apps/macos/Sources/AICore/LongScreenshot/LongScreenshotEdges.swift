import CoreGraphics
import Foundation

/// When a long screenshot's page has reached its end or its start (decision D6), from what the
/// frames show after someone asked it to scroll.
///
/// Two kinds of evidence count. A stationary observation after a scroll: Atd or the user
/// scrolled towards an edge and the page stayed still (scrolling that stops on its own sends no more
/// requests, so it is never taken for an edge). A bounce: with elastic scrolling the page
/// overshoots its end and springs back, which no request explains, so a reversal nobody asked
/// for that then settles marks the edge it came back from. A frame that matches nothing cancels
/// a bounce and leaves the requests to the next frame that matches: one showing the page moved,
/// whichever way, answers them all, since it may have moved either way unseen; one showing it
/// where it was leaves them waiting, so a frame caught mid-repaint at an edge does not hide it.
/// Nothing shows an edge while frames match nothing. The Accessibility scroll value read before
/// the phase only shortens the wait at the edge it reports.
///
/// Times are seconds on one monotonic clock shared by frames and requests.
public struct LongScreenshotEdges: Sendable {
  public enum Edge: Equatable, Sendable { case start, end }
  public enum Evidence: String, Sendable { case stationary, idle, bounce, clamp }
  private(set) var evidence: Evidence?

  /// How long an unanswered request waits, in seconds: the user's, Atd's own steps, and either
  /// at an edge the scroll value already reported. Atd's wait spans the step and the one it
  /// posts again (``LongScreenshotAutoScroll/answerWait``), so an app that was busy for a moment
  /// or dropped one event is not taken for the page's end.
  static let userWait = 0.5
  static let autoWait = 1.0
  static let hintedWait = 0.25
  /// The user's unanswered scrolling must add up to this many points; a stray tick is not a
  /// request to reach the end.
  static let userDistance: CGFloat = 32
  /// Sub-threshold opposite ticks right after an active manual scroll are decelerator rebounds.
  static let reboundIgnorePoints: CGFloat = 12
  static let reboundIgnoreWindow = 0.25
  /// A settled bounce has shown no movement for this long.
  static let bounceSettle = 0.15
  /// Requests and movement older than this no longer explain what a frame shows.
  static let memory = 1.5

  private struct Pending: Sendable {
    let since: Double
    let points: CGFloat
    let auto: Bool
    var observed: Evidence?
  }

  /// Requests and frame callbacks arrive on one serial queue, but the frame
  /// timestamps can precede several already delivered wheel events. Keep the
  /// unanswered part of the burst so a frame answers only its own input.
  private struct Request: Sendable {
    let direction: LongScreenshotDirection
    let auto: Bool
    let time: Double
    let points: CGFloat
    let burstPoints: CGFloat
    var pending: Pending?
  }

  private var requests: [Request] = []
  private var lastRequest: Request? { requests.last }
  private var lastMovement: (direction: LongScreenshotDirection, time: Double, matchedInput: Bool)?
  /// The direction a reversal nobody asked for came back from, until the page settles.
  private var bounce: LongScreenshotDirection?
  private var stillSince: Double?
  /// A frame matched nothing since the latest one that did: whether the page moved meanwhile
  /// is unknown until a frame matches again.
  private var unseen = false
  private var hinted: Set<LongScreenshotDirection> = []

  /// `scrollValue` is the scroll area's vertical value before the phase, when known.
  public init(scrollValue: Double?) {
    if let scrollValue, scrollValue >= 0.995 { hinted.insert(.down) }
    if let scrollValue, scrollValue <= 0.005 { hinted.insert(.up) }
  }

  /// Someone asked the page to scroll `points` towards `direction`'s edge (down: its end).
  /// Returns false when ignored as a sub-threshold decelerator rebound right after a flick.
  @discardableResult
  public mutating func request(
    _ direction: LongScreenshotDirection, points: CGFloat, auto: Bool, at time: Double
  ) -> Bool {
    let delta = abs(points)
    if !auto, delta < Self.reboundIgnorePoints,
      let last = lastRequest, !last.auto, last.direction == direction.opposite,
      last.burstPoints >= Self.userDistance, time - last.time < Self.reboundIgnoreWindow
    {
      return false
    }
    record(direction, delta: delta, auto: auto, at: time)
    return true
  }

  private mutating func record(
    _ direction: LongScreenshotDirection, delta: CGFloat, auto: Bool, at time: Double
  ) {
    while let first = requests.first, time - first.time >= Self.memory { requests.removeFirst() }
    let prior = lastRequest.flatMap { $0.direction == direction ? $0 : nil }
    let entry = Pending(
      since: prior?.pending?.since ?? time, points: (prior?.pending?.points ?? 0) + delta,
      auto: auto && (prior?.pending?.auto ?? true))
    requests.append(
      Request(
        direction: direction, auto: auto, time: time, points: delta,
        burstPoints: (prior?.burstPoints ?? 0) + delta, pending: entry))
  }

  /// WindowServer may present only a prefix of events that preceded the
  /// callback. Keep the tail for the next frame when the measured movement
  /// identifies an event boundary. Input never determines a document row.
  private func matchingEvent(_ points: CGFloat, at time: Double) -> Int? {
    let direction: LongScreenshotDirection = points > 0 ? .down : .up
    guard let end = requests.lastIndex(where: { $0.time <= time }),
      requests[end].direction == direction, let pending = requests[end].pending
    else { return nil }
    for index in (0...end).reversed() {
      let request = requests[index]
      guard request.direction == direction, request.time >= pending.since,
        let value = request.pending?.points
      else { break }
      if abs(value - abs(points)) <= 1 { return index }
      if value < abs(points) { break }
    }
    return nil
  }

  /// A reversal can be followed by another turn within one frame. Read
  /// every event presented by this frame, ignoring the already queued tail.
  func requested(
    _ direction: LongScreenshotDirection, after start: Double, through end: Double
  ) -> Bool {
    for event in requests.reversed() {
      if event.time <= start { break }
      if event.time <= end && event.direction == direction { return true }
    }
    return false
  }

  func corroborates(_ points: CGFloat, at time: Double) -> Bool {
    matchingEvent(points, at: time) != nil
  }

  /// Was the last visual displacement explained by an event boundary?
  /// Applications can rescale a wheel, so the answer expires with motion.
  func tracksInput(at time: Double) -> Bool {
    motion(at: time) != nil && lastMovement?.matchedInput == true
  }

  private mutating func answer(_ matched: Int?, at time: Double) {
    guard let index = matched ?? requests.lastIndex(where: { $0.time <= time }) else { return }
    var answered = requests[index]
    // Motion in either direction accounts for the input up to this
    // frame. The direction remains available for detecting a bounce.
    answered.pending = nil
    let queued = requests[(index + 1)...]
    requests = [answered]
    for event in queued {
      record(event.direction, delta: event.points, auto: event.auto, at: event.time)
    }
  }

  mutating func withdrawAutoRequest(at time: Double) {
    guard let request = lastRequest, request.auto, request.time == time else { return }
    requests.removeAll()
  }

  /// A frame showed the page `offset` rows further down (up when negative).
  public mutating func moved(_ offset: Int, at time: Double, scale: CGFloat = 1) {
    guard offset != 0 else { return still(at: time) }
    let direction: LongScreenshotDirection = offset > 0 ? .down : .up
    let matched = matchingEvent(CGFloat(offset) / scale, at: time)
    answer(matched, at: time)
    unseen = false
    hinted.remove(direction)
    // Springing back from an edge: the latest request went the other way, towards that edge,
    // and so did the page just before. Without a request (a dragged scroll bar) a reversal is
    // only a reversal. A spring back spans several frames; the bounce stands while it goes on.
    let towardsEdge = recentRequest(at: time)?.direction == direction.opposite
    let springing = bounce == direction.opposite && lastMovement?.direction == direction
    if towardsEdge, let previous = lastMovement, previous.direction == direction.opposite,
      time - previous.time < Self.memory
    {
      bounce = direction.opposite
    } else if !springing {
      bounce = nil
    }
    lastMovement = (direction, time, matched != nil)
    stillSince = nil
  }

  /// A frame showed the page where it was.
  public mutating func still(at time: Double, idle: Bool = false) {
    unseen = false
    if stillSince == nil { stillSince = time }
    if let request = lastRequest, time >= request.time,
      let entry = request.pending, idle || time - entry.since >= Self.bounceSettle
    {
      requests[requests.count - 1].pending?.observed = idle ? .idle : .stationary
    }
  }

  /// Clears request, movement, and unseen state once a bottom clamp is confirmed.
  mutating func clearAfterClamp() {
    evidence = .clamp
    requests.removeAll()
    lastMovement = nil
    bounce = nil
    stillSince = nil
    unseen = false
  }

  /// A frame matched nothing: the page may have moved, so no bounce stands, and the requests
  /// wait for a frame that matches.
  public mutating func unmatched() {
    unseen = true
    if !requests.isEmpty { requests[requests.count - 1].pending?.observed = nil }
    bounce = nil
    stillSince = nil
  }

  /// The edge the evidence shows by `time`, once; nil while it shows none.
  public mutating func edge(at time: Double) -> Edge? {
    guard !unseen else { return nil }
    if let request = lastRequest, let entry = request.pending, let observation = entry.observed {
      let wait =
        hinted.contains(request.direction)
        ? Self.hintedWait : entry.auto ? Self.autoWait : Self.userWait
      if time - entry.since >= wait, entry.auto || entry.points >= Self.userDistance {
        requests[requests.count - 1].pending = nil
        evidence = observation
        return request.direction == .down ? .end : .start
      }
    }
    if let bounce, let stillSince, time - stillSince >= Self.bounceSettle {
      self.bounce = nil
      evidence = .bounce
      return bounce == .down ? .end : .start
    }
    return nil
  }

  /// Whether a frame that matches nothing is the page moving too far (rather than changing in
  /// place): someone asked it to scroll, or it was just moving.
  public func isActive(at time: Double) -> Bool {
    recentRequest(at: time) != nil || motion(at: time) != nil
  }

  func motion(at time: Double) -> LongScreenshotDirection? {
    guard let lastMovement, time - lastMovement.time < Self.memory / 3 else { return nil }
    return lastMovement.direction
  }

  /// Where the page was most likely heading: the latest request's direction, else the latest
  /// movement's, else down.
  public func heading(at time: Double) -> LongScreenshotDirection {
    if let request = recentRequest(at: time) { return request.direction }
    return lastMovement?.direction ?? .down
  }

  /// The latest scroll request while still fresh, with unanswered and burst points and request age.
  public func recentRequest(
    at time: Double
  ) -> (
    direction: LongScreenshotDirection, auto: Bool, pendingPoints: CGFloat, burstPoints: CGFloat,
    age: Double
  )? {
    guard let lastRequest = requests.last(where: { $0.time <= time }),
      time - lastRequest.time < Self.memory
    else {
      return nil
    }
    return (
      lastRequest.direction, lastRequest.auto, lastRequest.pending?.points ?? 0,
      lastRequest.burstPoints, time - lastRequest.time
    )
  }
}

extension LongScreenshotDirection {
  public var opposite: LongScreenshotDirection { self == .down ? .up : .down }
}
