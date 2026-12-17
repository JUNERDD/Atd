import AICore
import AppKit

/// Scrolling during the live phase: Atd's own (decision D4) and the user's, which both tell the
/// engine where the page was asked to go, the evidence for its ends (D6).
///
/// Atd scrolls in a closed loop that ``LongScreenshotAutoScroll`` paces from what the stitched
/// frames show: each step is delivered as a window-routed continuous pixel scroll-wheel event
/// through ``LongScreenshotAutoScroller`` without moving the real cursor, and the next waits until
/// the page answered it. Events carry ``scrollEventMarker`` or the computer-driver tag, so
/// monitors can leave them out (``isSynthesized(_:)``).
extension LongScreenshotCapture {
  /// "ATDSCROL" in ASCII: the marker in `eventSourceUserData` of fallback scroll events Atd posts.
  nonisolated static let scrollEventMarker: Int64 = 0x4154_4453_4352_4F4C

  /// Whether `event`, as an event monitor received it, is one auto-scroll posted (either by the
  /// `atd-computer-driver` helper or directly by Atd's fallback): it carries ``scrollEventMarker``
  /// or the driver's tag, or Atd's process posted it.
  nonisolated static func isSynthesized(_ event: NSEvent) -> Bool {
    guard let event = event.cgEvent else { return false }
    let marker = event.getIntegerValueField(.eventSourceUserData)
    return marker == scrollEventMarker
      || (UInt64(bitPattern: marker) & 0xFFFF_FFFF_0000_0000) == 0x0A1D_0000_0000_0000
      || event.getIntegerValueField(.eventSourceUnixProcessID) == Int64(getpid())
  }

  /// Turns auto-scroll on: `.needsPermission` without the grant to post events, `.atLimit` once
  /// the image is as long as it can be. Scrolls down until the page ends, the image reaches its
  /// limit, stitching loses the page for good, the user scrolls, or ``stopAutoScroll()``.
  func startAutoScroll() -> LongScreenshotAutoScrollStart {
    if progress.reachedLimit { return .atLimit }
    guard CGPreflightPostEventAccess() else {
      diagnostics.event("auto_permission")
      return .needsPermission
    }
    guard autoScroll == nil, !ended, !finishing else { return .started }
    acceptsUserMomentum = false
    autoScroll = Task { [weak self] in
      await self?.scrollToEnd()
      // A cancelled loop was already ended by whoever cancelled it, and a newer one may run.
      guard !Task.isCancelled else { return }
      self?.autoScrollEnded()
    }
    var next = progress
    next.autoScrolling = true
    publish(next)
    return .started
  }

  func stopAutoScroll() {
    guard let autoScroll else { return }
    autoScroll.cancel()
    autoScrollEnded()
  }

  /// The user scrolled the live page by `deltaY` points, positive towards the page's start
  /// (AppKit's `scrollingDeltaY`, natural scrolling already applied; lines converted to points by
  /// the caller). Atd's own scrolling stops on intentional manual input: the user took over.
  func directUserScrolled(_ event: NSEvent, deltaY: CGFloat) {
    guard !ended, !finishing else { return }
    if let driverPID = autoScroller.driverPID,
      event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) == Int64(driverPID)
    {
      return
    }
    if event.momentumPhase != [] {
      guard acceptsUserMomentum, autoScroll == nil else { return }
    } else if event.phase == .began || deltaY != 0 {
      stopAutoScroll()
      acceptsUserMomentum = true
    }
    guard deltaY != 0 else { return }
    let direction: LongScreenshotDirection = deltaY > 0 ? .up : .down
    let now = Self.now
    let time = event.timestamp > 0 && event.timestamp <= now ? event.timestamp : now
    if let output {
      output.request(direction, points: abs(deltaY), auto: false, at: time)
    } else {
      startupScrolls.append(.init(direction: direction, points: abs(deltaY), time: time))
    }
    checkEdges()
  }

  // MARK: Private

  private static var now: Double { ProcessInfo.processInfo.systemUptime }

  var resolvedScrollLocation: CGPoint { scrollLocation?() ?? bandCenter }

  /// The band in Quartz points: where scroll events go.
  private var bandCenter: CGPoint {
    let band = target.scrollArea.map { $0.intersection(target.selection) } ?? target.selection
    let local = band.isNull || band.isEmpty ? target.selection : band
    return CGPoint(
      x: target.displayFrame.minX + local.midX, y: target.displayFrame.minY + local.midY)
  }

  /// The loop: what the pacer says, until it stops. Before the first frame is stitched it only
  /// waits (a step then would scroll away the start the selection framed), and the engine may
  /// not exist yet.
  private func scrollToEnd() async {
    if target.windowID != nil {
      _ = await autoScroller.prepare()
      guard !Task.isCancelled, !ended else { return }
    }
    var pacer = LongScreenshotAutoScroll(at: Self.now)
    while !Task.isCancelled, !ended {
      let before = progress
      let seen = await output?.observation() ?? .init(started: false)
      guard !Task.isCancelled, !ended else { return }
      switch pacer.next(seen, at: Self.now) {
      case .wait:
        // A publication may already have run while the queue was sampled.
        // In that case there is no pending callback to wake this wait.
        if progress != before { continue }
        // A progress callback wakes the pacer immediately. The timeout only
        // keeps its startup, settle and no-response clocks running during gaps.
        let wait = Task { try await Task.sleep(for: .milliseconds(30)) }
        autoScrollWait = wait
        _ = await wait.result
        guard !Task.isCancelled else { return }
        autoScrollWait = nil
      case .scroll(let direction, let points):
        let location = resolvedScrollLocation
        guard let pid = target.pid, let output else {
          diagnostics.event("auto_no_target")
          return
        }
        let requestedAt = Self.now
        output.request(direction, points: points, auto: true, at: requestedAt)
        let sent = await autoScroller.scroll(
          pid: pid, windowID: target.windowID, direction: direction, points: points, at: location)
        let dispatchedAt = Self.now
        output.enqueue { $0.dispatched(sent, requestedAt: requestedAt, at: dispatchedAt) }
        guard !Task.isCancelled, !ended else { return }
        guard sent else {
          diagnostics.event("auto_dispatch_failed")
          return
        }
      case .stop(let reason):
        let code =
          switch reason {
          case .noFrames: "auto_no_frames"
          case .unanswered: "auto_unanswered"
          case .lost: "auto_lost"
          case .end: "auto_end"
          case .limit: "auto_limit"
          }
        diagnostics.event(code)
        return
      }
    }
  }

  private func autoScrollEnded() {
    autoScrollWait?.cancel()
    autoScrollWait = nil
    autoScroll = nil
    guard progress.autoScrolling else { return }
    var next = progress
    next.autoScrolling = false
    publish(next)
  }

  /// Finish the settle interval after a stationary observation or bounce.
  private func checkEdges() {
    edgeCheck?.cancel()
    edgeCheck = Task { [weak self] in
      for _ in 0..<6 {
        try? await Task.sleep(for: .milliseconds(250))
        guard !Task.isCancelled, let output = self?.output else { return }
        output.enqueue { $0.tick(at: ProcessInfo.processInfo.systemUptime) }
      }
    }
  }
}
