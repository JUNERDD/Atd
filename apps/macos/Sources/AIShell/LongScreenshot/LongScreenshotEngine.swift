import AICore
import CoreGraphics
import CoreVideo
import Foundation
import Synchronization

/// The stitching side of a long screenshot: what frames have shown (``LongScreenshotStitch``)
/// and the pixels kept for the image. The stream queue owns frame processing. A separate
/// single pending update lets the main actor consume progress and the matching thumbnail
/// without waiting for the next frame's matching, compression or pixel copies.
nonisolated final class LongScreenshotEngine: Sendable {
  struct StartupScroll: Sendable {
    let direction: LongScreenshotDirection
    let points: CGFloat
    let time: Double
  }

  struct State: Sendable {
    var counters = LongScreenshotDiagnostics.Counters()
    var original: CGImage?
    var startupScrolls: [StartupScroll] = []
    /// A held selection is provisional until the first live image or
    /// an input directed at that selection establishes the reference.
    var provisional = false
    var stitch: LongScreenshotStitch?
    var first: LongScreenshotRows?
    var firstThumbnail: LongScreenshotThumbnails.Image?
    var strips: LongScreenshotStrips?
    var head: LongScreenshotRows?
    var tail: LongScreenshotRows?
    var headThumbnail: LongScreenshotThumbnails.Image?
    var tailThumbnail: LongScreenshotThumbnails.Image?
    var margins: LongScreenshotMargins?
    var thumbnails: LongScreenshotThumbnails?
    var stopped = false
    /// Counts changes to the kept pixels, so an unchanged preview is not drawn again.
    var revision = 0
    var published: LongScreenshotProgress?
    var preview: LongScreenshotRender.Preview?
  }

  struct Publication: Sendable {
    let progress: LongScreenshotProgress
    let preview: LongScreenshotRender.Preview
    let publishedAt: Double
    let coalesced: Int
  }

  /// A locked frame's pixels from the selection's first column
  /// (``LongScreenshotGeometry/imageColumns``), valid only during ``receive(_:at:)``.
  struct Frame {
    let base: UnsafeRawPointer
    let bytesPerRow: Int

    func rows(_ rows: Range<Int>, width: Int) -> LongScreenshotRows {
      LongScreenshotRows(copying: rows, of: base, bytesPerRow: bytesPerRow, width: width)
    }
  }

  let geometry: LongScreenshotGeometry
  let diagnostics: LongScreenshotDiagnostics?
  let scrollValue: Double?
  let state: Mutex<State>
  let pending = Mutex<Publication?>(nil)
  private let scratch = LongScreenshotScratch()
  let changed: @MainActor @Sendable () -> Void

  init(
    geometry: LongScreenshotGeometry, scrollValue: Double?,
    diagnostics: LongScreenshotDiagnostics? = nil,
    original: CGImage? = nil, startupScrolls: [StartupScroll] = [],
    changed: @escaping @MainActor @Sendable () -> Void
  ) {
    var initial = State(original: original, startupScrolls: startupScrolls)
    for startupScroll in startupScrolls {
      initial.counters.request(
        startupScroll.direction, points: startupScroll.points, auto: false,
        at: startupScroll.time)
    }
    state = Mutex(initial)
    self.geometry = geometry
    self.diagnostics = diagnostics
    self.scrollValue = scrollValue
    self.changed = changed
  }

  /// A complete frame, on the stream's queue. Frames of another size or format are skipped.
  func receive(_ buffer: CVPixelBuffer, at time: Double, delay: Double = 0) {
    let started = ProcessInfo.processInfo.systemUptime
    let status = state.withLock { (stopped: $0.stopped, prepare: $0.original != nil) }
    if status.prepare { prepareSelection() }
    guard !status.stopped,
      CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
      CVPixelBufferGetWidth(buffer) == geometry.streamWidth,
      CVPixelBufferGetHeight(buffer) == geometry.height,
      CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess
    else { return skippedFrame() }
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return skippedFrame() }
    let locked = ProcessInfo.processInfo.systemUptime
    let bytesPerRow = CVPixelBufferGetBytesPerRow(buffer)
    guard let (signature, areaSignature) = signatures(base, bytesPerRow: bytesPerRow)
    else { return skippedFrame() }
    let measured = ProcessInfo.processInfo.systemUptime
    let hasArea = geometry.measuresArea
    // Every copy keeps the selection's columns only: the stream's others are measured, not kept.
    let frame = Frame(
      base: UnsafeRawPointer(base).advanced(by: geometry.imageColumns.lowerBound * 4),
      bytesPerRow: bytesPerRow)
    var refreshMargins = false
    let shouldHop = state.withLock { state -> Bool in
      guard !state.stopped else { return false }
      state.counters.frame(at: time, delay: delay, started: started)
      let provisional = state.provisional
      state.provisional = false
      if state.counters.frames == 1 {
        diagnostics?.event(
          "first_frame",
          "width=\(geometry.width) band=\(geometry.bandRows.count) area=\(geometry.areaRows.count)"
            + " scale=\(geometry.scale) extended=\(hasArea) delayMs=\(state.counters.maxDelayMs)"
            + " frozen=\(state.stitch != nil)")
      }
      guard var stitch = state.stitch else {
        startLive(&state, frame: frame, buffer: buffer, band: signature, area: areaSignature)
        return publish(&state)
      }
      let bounds = stitch.lo..<stitch.hi
      let update = stitch.add(
        signature, area: areaSignature, previousAreaPosition: state.margins?.position, at: time)
      if provisional, stitch.lastDecision?.rejection != nil, stitch.gap?.hasMotion != true {
        startLive(&state, frame: frame, buffer: buffer, band: signature, area: areaSignature)
        return publish(&state)
      }
      state.stitch = stitch
      apply(update, to: &state, frame: frame)
      if let diagnostics {
        state.counters.record(
          diagnostics, stitch: stitch, update: update, at: time,
          complete: true, previousBounds: bounds)
      }
      let matched = stitch.lastDecision?.rejection == nil && stitch.lost == nil && !stitch.isAdrift
      refreshMargins = hasArea && matched && state.margins?.position != stitch.position
      return publish(&state)
    }
    // The preview only needs committed pixels. Refresh the bridge on the
    // serial stream queue while AppKit can already consume this update.
    hop(shouldHop)
    state.withLock { state in
      guard !state.stopped else { return }
      if refreshMargins, let stitch = state.stitch {
        state.margins?.capture(stitch, base: frame.base, bytesPerRow: frame.bytesPerRow)
      }
      state.counters.processed(
        lock: locked - started, measure: measured - locked,
        stitch: ProcessInfo.processInfo.systemUptime - measured)
    }
  }

  /// A frame ScreenCaptureKit reported as unchanged, on the stream's queue.
  func idle(at time: Double) {
    prepareSelection()
    advance(at: time, idle: true) { $0.idle(at: time) }
  }

  func skippedFrame() {
    state.withLock { $0.counters.invalid += 1 }
  }

  func signatures(_ base: UnsafeRawPointer, bytesPerRow: Int)
    -> (LongScreenshotSignature, LongScreenshotSignature?)?
  {
    LongScreenshotSignature.measure(
      pixels: base, bytesPerRow: bytesPerRow, geometry: geometry, scratch: scratch)
  }

  /// Time passed without frames: an unanswered request may now show an edge.
  func tick(at time: Double) {
    advance(at: time, idle: false) { $0.tick(at: time) }
  }

  func request(
    _ direction: LongScreenshotDirection, points: CGFloat, auto: Bool, at time: Double
  ) {
    let early = state.withLock { state in
      guard !state.stopped else { return false }
      state.counters.request(direction, points: points, auto: auto, at: time)
      if let diagnostics { state.counters.checkSilence(diagnostics, at: time) }
      if state.stitch == nil {
        state.startupScrolls.append(StartupScroll(direction: direction, points: points, time: time))
        return true
      }
      // Manual and automatic scrolling now start from the visible selection.
      state.provisional = false
      state.stitch?.request(direction, points: points, auto: auto, at: time)
      return false
    }
    if early { prepareSelection() }
  }

  func dispatched(_ sent: Bool, requestedAt start: Double, at time: Double) {
    state.withLock { state in
      guard !state.stopped else { return }
      state.counters.maxDispatchMs = max(state.counters.maxDispatchMs, Int((time - start) * 1000))
      if !sent { state.stitch?.withdrawAutoRequest(at: start) }
    }
  }

  /// Taking the one pending value also allows the next main-actor hop.
  func takeProgress() -> Publication? {
    pending.withLock { value in
      defer { value = nil }
      return value
    }
  }

  /// What the auto-scroll loop decides on (``LongScreenshotAutoScroll``).
  var autoScrollObservation: LongScreenshotAutoScroll.Observation {
    state.withLock { state in
      guard let stitch = state.stitch else { return .init(started: false) }
      return .init(
        started: true, position: stitch.position, movingRows: stitch.movingRows.count,
        scale: geometry.scale, adrift: stitch.isAdrift, lost: stitch.lost,
        reachedEnd: stitch.isAtEnd, reachedLimit: stitch.reachedLimit)
    }
  }

  /// Adds the scroll area's part below the selection to the image, or takes it out again.
  func includeTail(_ included: Bool) {
    hop(
      state.withLock { state in
        guard !state.stopped, var stitch = state.stitch, stitch.includesTail != included
        else { return false }
        stitch.includesTail = included
        state.stitch = stitch
        return publish(&state)
      })
  }

  enum Handoff: Sendable {
    case incomplete
    case sealed(LongScreenshotRender.Parts?)
  }

  /// Only a complete result consumes the session. A real hole must
  /// never turn into a successful export of the prefix before the hole.
  func take() -> Handoff {
    state.withLock { state in
      if let stitch = state.stitch, stitch.lost != nil || stitch.gap?.hasMotion == true {
        diagnostics?.event(
          "incomplete",
          "rows=\(stitch.imageRows) lost=\(stitch.lost != nil) motion=\(stitch.gap?.hasMotion == true)"
        )
        return .incomplete
      }
      if !state.stopped, let diagnostics {
        state.counters.summary(diagnostics, result: "finish", rows: state.stitch?.imageRows ?? 0)
      }
      pending.withLock { $0 = nil }
      defer { state = State(stopped: true) }
      guard let stitch = state.stitch, let first = state.first,
        let space = state.thumbnails?.space
      else { return .sealed(nil) }
      return .sealed(
        LongScreenshotRender.Parts(
          layout: stitch.layout, first: first, head: state.head, tail: state.tail,
          strips: state.strips?.chunks ?? [], space: space))
    }
  }

  /// Stops taking frames and drops every pixel.
  func discard() {
    state.withLock { state in
      if !state.stopped, let diagnostics {
        state.counters.summary(diagnostics, result: "cancel", rows: state.stitch?.imageRows ?? 0)
      }
      pending.withLock { $0 = nil }
      state = State(stopped: true)
    }
  }
}
