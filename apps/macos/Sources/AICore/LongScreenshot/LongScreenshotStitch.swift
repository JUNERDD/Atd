import CoreGraphics
import Foundation

/// The stitched range of a long screenshot: which stretch of the page it holds, where the latest
/// frame sits in it, and what each new frame adds (decisions D3, D6).
///
/// Positions are *document rows*: the first frame's band row `r` is document row `r`, and a
/// frame at position `p` shows document rows `p + r` in its band's moving part (between the
/// sticky header and the pinned footer). The first frame provides the moving rows it shows;
/// rows above and below them come from later frames as *strips* the shell copies out of those
/// frames, above (growing up) and below (growing down). Header, footer and side columns are
/// drawn once from the first frame (``layout``).
///
/// Motion is measured between successive frames and anchored to committed references.
/// A frame that can be located but cannot supply a clean join remains available
/// to registration only. Older positions and both edges allow re-localisation.
/// An unmatched frame during scrolling leaves stitching *adrift* (``isAdrift``).
/// A repaint or a folding header can interrupt tracking briefly. Only after
/// ``lostAfter`` without a verified join is stitching ``lost``.
public struct LongScreenshotStitch: Sendable {
  public typealias Edge = LongScreenshotEdges.Edge

  /// What the shell does after describing a frame, an idle frame or the passing of time.
  public struct Update: Equatable, Sendable {
    /// Band-relative rows of the current frame (or the previous matched area) to add above or
    /// below the stitched rows, top to bottom.
    public var above: Range<Int>?
    public var below: Range<Int>?
    public var previousAbove: Range<Int>?
    public var previousBelow: Range<Int>?
    /// The page's edge lay inside what was stitched (an elastic overshoot): strips keep only the
    /// document rows from `keepFrom` and those before `keepBefore`.
    public var keepFrom: Int?
    public var keepBefore: Int?
    /// The page reached this edge: when the geometry has rows past the band on that side, the
    /// shell keeps them from the latest frame as the head or the tail.
    public var reached: Edge?
    /// The page grew past an edge it had reached (content loaded there): the head or tail kept
    /// at it goes, as stitching resumes past it.
    public var dropsHead = false
    public var dropsTail = false

    public init() {}

    public var isEmpty: Bool { self == Update() }
  }

  struct Reference: Sendable {
    let signature: LongScreenshotSignature
    let area: LongScreenshotSignature?
    let position: Int
    var frameID = 0
    var storageBytes: Int { signature.storageBytes + (area?.storageBytes ?? 0) }
  }

  public private(set) var frameID = 0
  public private(set) var lastDecision: Decision?
  public var lastEdgeEvidence: LongScreenshotEdges.Evidence? { edges.evidence }
  let initialProfile: LongScreenshotProfile?
  var seams = Seams()

  public let geometry: LongScreenshotGeometry
  /// The sticky header and pinned footer as moving pairs have shown them, the smallest seen (a
  /// row that moved in any pair is not static); nil before the page first moved.
  public internal(set) var statics: LongScreenshotMatcher.Static?
  var areaStatics: LongScreenshotMatcher.Static?
  /// Each side's fixed columns: how many pairs saw some, and the fewest any of them saw. A side
  /// counts once two pairs saw it; a pair that saw none there proves nothing (its segments may
  /// have been blank).
  var leftSide = (pairs: 0, columns: 0)
  var rightSide = (pairs: 0, columns: 0)
  /// The same for the scroll area's signature, counted in its own columns
  /// (``LongScreenshotGeometry/measuredColumns``), which may reach past the band's.
  var areaLeftSide = (pairs: 0, columns: 0)
  var areaRightSide = (pairs: 0, columns: 0)
  /// The latest matched frame's position.
  public internal(set) var position = 0
  /// Document rows held as strips above the first frame's rows, and below them.
  public internal(set) var stripsAbove: Range<Int>?
  public internal(set) var stripsBelow: Range<Int>?
  public internal(set) var lost: LongScreenshotDirection?
  /// Since when frames have matched nothing while the page was scrolled, and where it was most
  /// likely heading: what becomes ``lost`` after ``lostAfter``.
  var drift: (since: Double, heading: LongScreenshotDirection)?
  public private(set) var scrolled = false
  /// The image holds the page's end, or its start, until the page grows past it.
  public internal(set) var reachedEnd = false
  public internal(set) var reachedStart = false
  /// The image is as tall as it may be (``LongScreenshotGeometry/maxRows``): nothing more is
  /// stitched either way. Stays.
  public internal(set) var reachedLimit = false
  /// The page reached its start with rows of the scroll area above the band that fit the image.
  public internal(set) var offersHead = false
  /// Off until asked, so the image starts where the selection does.
  public var includesHead = false
  /// The page reached its end with rows of the scroll area below the band that fit the image:
  /// the shell keeps them, and they join the image while ``includesTail``.
  public internal(set) var offersTail = false
  /// The user's choice to add the rows below the band once the page's end is reached; off until
  /// they ask, so the image ends where the selection does.
  public var includesTail = false
  /// Where the latest frame was when each edge was reached.
  var endPosition: Int?
  var startPosition: Int?
  var current: Reference
  /// One provisional signature, never a source of pixels, waypoints, or edge evidence.
  var pendingMotion: Reference?
  /// The frame that matched before ``current``; nil until a second one did.
  var previous: Reference?
  var low: Reference
  var high: Reference
  var waypoints: [Reference]
  var edges: LongScreenshotEdges
  var clamp = ClampState()
  private var lastFrameTime = -Double.infinity
  var reversedWhileUnmatched = false
  /// The last rejected frame may already have left the observable region.
  /// A repaint without such a jump does not break document continuity.
  public private(set) var gap: Gap?
  var missingCoverage: Bool { gap?.beyondWindow == true || (gap?.changes ?? 0) >= 3 }

  /// Starts from the first frame. `scrollValue` is the scroll area's vertical value before the
  /// phase, when Accessibility reported one.
  public init(
    geometry: LongScreenshotGeometry, first: LongScreenshotSignature,
    firstArea: LongScreenshotSignature? = nil, scrollValue: Double?
  ) {
    self.geometry = geometry
    initialProfile = first.profile
    let reference = Reference(signature: first, area: firstArea, position: 0)
    current = reference
    low = reference
    high = reference
    waypoints = [reference]
    edges = LongScreenshotEdges(scrollValue: scrollValue)
  }

  /// How long frames may match nothing while the page is scrolled before stitching is lost.
  public static let lostAfter = 0.3

  /// The band's height in rows.
  public var bandHeight: Int { geometry.bandRows.count }
  /// The rows above or below the band are in the image.
  public var addedHead: Bool { offersHead && includesHead }
  public var addedTail: Bool { offersTail && includesTail }
  /// The latest frame matched nothing while the page was scrolled: stitching waits for one that
  /// does, and the page should not be scrolled further meanwhile.
  public var isAdrift: Bool { drift != nil }
  /// The static parts in use: none before the page first moved.
  public var applied: LongScreenshotMatcher.Static {
    var parts = statics ?? .none
    parts.left = leftSide.pairs >= 2 ? leftSide.columns : 0
    parts.right = rightSide.pairs >= 2 ? rightSide.columns : 0
    return parts
  }
  /// The moving part of the band, in band rows.
  public var movingRows: Range<Int> {
    LongScreenshotMatcher.movingRegion(rows: bandHeight, known: applied)
  }
  /// The stitched document rows.
  public var lo: Int { min(movingRows.lowerBound, stripsAbove?.lowerBound ?? .max) }
  public var hi: Int { max(movingRows.upperBound, stripsBelow?.upperBound ?? .min) }

  /// Someone asked the page to scroll `points` towards `direction` (down: towards its end).
  public mutating func request(
    _ direction: LongScreenshotDirection, points: CGFloat, auto: Bool, at time: Double
  ) {
    guard edges.request(direction, points: points, auto: auto, at: time) else { return }
    noteClampRequest(direction, points: points, auto: auto, at: time)
  }

  /// The driver failed to dispatch. Do not use this request as page-end evidence
  /// or withdraw a subsequent manual scroll that took over while it was in flight.
  public mutating func withdrawAutoRequest(at time: Double) {
    edges.withdrawAutoRequest(at: time)
    if clamp.probe?.since == time { clearTransientClamp() }
  }

  /// A new complete frame.
  public mutating func add(
    _ frame: LongScreenshotSignature, area: LongScreenshotSignature? = nil,
    previousAreaPosition: Int? = nil, at time: Double
  ) -> Update {
    frameID += 1
    if let heading = lost ?? drift?.heading, !reversedWhileUnmatched,
      edges.requested(heading.opposite, after: lastFrameTime, through: time)
    {
      reversedWhileUnmatched = true
    }
    lastFrameTime = time
    let match = matchFrame(frame, area: area, at: time)
    let reference = match.reference
    let input = edges.recentRequest(at: time)
    let windowRows = coverage(of: match)
    defer { gap = unresolved(frame, area: area, at: time, windowRows: windowRows) }
    let tracked = reference.frameID == pendingMotion?.frameID
    let historical = !tracked && reference.frameID != current.frameID
    pendingMotion = nil
    lastDecision = Decision(
      source: match.source, referenceID: reference.frameID, referencePosition: reference.position,
      target: match.target, historical: historical,
      tracked: tracked, direct: match.direct, pendingPoints: input?.pendingPoints ?? 0,
      windowRows: windowRows, overlapRows: match.overlapRows, missingCoverage: missingCoverage,
      rejection: match.rejection,
      competingTarget: match.competingTarget)
    guard let target = match.target, match.rejection == nil else {
      noteUnmatched(frame, at: time)
      return tick(at: time)
    }

    if !tracked, match.outcome == .still && target == position {
      lastDecision?.seam = .inside
      clearTransientClamp()
      edges.still(at: time)
      drift = nil
      lost = nil
      reversedWhileUnmatched = false
      return tick(at: time)
    }

    // The static mask and both document bounds change together. A rejected gap must
    // not teach the next frame a new mask, clear its scroll request or move an edge.
    var next = withMatchedStatics(match)
    let delta = target - position
    let prior = previousAreaPosition == position ? previousAreaPosition : nil
    let observation = Reference(signature: frame, area: area, position: target, frameID: frameID)
    let canBridge =
      area != nil
      && (!geometry.usesWindowColumn
        || (match.source == .area && reference.frameID == current.frameID))
    let join = next.join(
      frame, area: canBridge ? area : nil, target: target, match: match,
      tracked: tracked, previousAreaPosition: prior)
    lastDecision?.seam = join.evidence
    guard join.evidence != .conflict, join.evidence != .insufficient else {
      if match.source != .correlation, !historical {
        pendingMotion = observation
      }
      lastDecision?.rejection = .seam
      noteUnmatched(frame, at: time)
      return tick(at: time)
    }
    guard
      let update = next.grow(
        at: target, hasArea: canBridge, previousAreaPosition: prior, cut: join.cut)
    else {
      lastDecision?.rejection = .gap
      resetClamp()
      drift = nil
      edges.unmatched()
      lost = delta >= 0 ? .down : .up
      return Update()
    }

    next.seams.record(
      update, from: frame, at: target, previous: current,
      initial: initialProfile, moving: next.movingRows)
    next.scrolled = scrolled || delta != 0
    next.drift = nil
    next.lost = nil
    next.reversedWhileUnmatched = false
    next.resetClamp()
    if match.reanchoredStill {
      next.edges.still(at: time)
    } else {
      next.edges.moved(delta, at: time, scale: geometry.scale)
    }
    next.lastDecision = lastDecision
    next.remember(observation)
    self = next
    return update.merged(with: tick(at: time))
  }

  /// A frame ScreenCaptureKit reported as unchanged: the page still where the latest frame
  /// showed it, matched or not.
  public mutating func idle(at time: Double) -> Update {
    if clamp.probe != nil {
      observeClamp(at: time, idle: true)
    } else if lost == nil, drift == nil, clamp.lastUnmatched == nil {
      edges.still(at: time, idle: true)
    }
    return tick(at: time)
  }

  /// The passing of time: frames that kept matching nothing make stitching lost, and an
  /// unanswered request may now show an edge.
  public mutating func tick(at time: Double) -> Update {
    if let clamped = checkClamp(at: time) { return clamped }
    if lost == nil, let drift, time - drift.since >= Self.lostAfter {
      lost = drift.heading
      self.drift = nil
    }
    guard lost == nil, drift == nil, let edge = edges.edge(at: time) else { return Update() }
    return reach(edge)
  }
}
