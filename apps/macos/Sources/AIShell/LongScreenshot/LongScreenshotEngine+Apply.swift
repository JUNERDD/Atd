import AICore
import CoreGraphics
import CoreVideo
import Foundation
import Synchronization

nonisolated extension LongScreenshotEngine {
  struct InitialSeed {
    let thumbnails: LongScreenshotThumbnails
    let first: LongScreenshotRows
    let firstThumbnail: LongScreenshotThumbnails.Image
    let margins: LongScreenshotMargins?
  }

  /// Keep the initial pixels and their thumbnail source together.
  func prepareInitial(_ first: LongScreenshotRows, space: CGColorSpace) -> InitialSeed {
    let thumbnails = LongScreenshotThumbnails(width: geometry.width, space: space)
    let firstThumbnail = thumbnails.make(first)
    let margins =
      geometry.measuresArea ? LongScreenshotMargins(first: first, geometry: geometry) : nil
    return InitialSeed(
      thumbnails: thumbnails, first: first, firstThumbnail: firstThumbnail, margins: margins)
  }

  func start(_ state: inout State, seed: InitialSeed, stitch: LongScreenshotStitch) {
    state.thumbnails = seed.thumbnails
    state.first = seed.first
    state.firstThumbnail = seed.firstThumbnail
    state.strips = LongScreenshotStrips(width: geometry.width, thumbnails: seed.thumbnails)
    state.margins = seed.margins
    state.stitch = stitch
    for request in state.startupScrolls {
      state.stitch?.request(
        request.direction, points: request.points, auto: false, at: request.time)
    }
    state.startupScrolls.removeAll()
    state.original = nil
    state.revision += 1
  }

  func advance(
    at time: Double, idle: Bool,
    _ step: (inout LongScreenshotStitch) -> LongScreenshotStitch.Update
  ) {
    hop(
      state.withLock { state in
        guard !state.stopped else { return false }
        if idle {
          state.counters.idle += 1
          state.counters.observed(at: time)
        } else if let diagnostics {
          state.counters.checkSilence(diagnostics, at: time)
        }
        guard var stitch = state.stitch else { return false }
        let wasLost = stitch.lost != nil
        let bounds = stitch.lo..<stitch.hi
        let update = step(&stitch)
        if let diagnostics, !update.isEmpty || wasLost != (stitch.lost != nil) {
          state.counters.record(
            diagnostics, stitch: stitch, update: update, at: time,
            complete: false, previousBounds: bounds)
        }
        state.stitch = stitch
        apply(update, to: &state, frame: nil)
        return publish(&state)
      })
  }

  /// Copies the rows `update` asks for out of `frame` and `margins`, trims what an edge cut,
  /// and keeps the head or tail when an edge was reached.
  func apply(_ update: LongScreenshotStitch.Update, to state: inout State, frame: Frame?) {
    guard !update.isEmpty, let stitch = state.stitch, var strips = state.strips else { return }
    let width = geometry.width
    let totalAbove = (update.previousAbove?.count ?? 0) + (update.above?.count ?? 0)
    if let startTop = stitch.stripsAbove?.lowerBound, totalAbove > 0 {
      var cursor = startTop + totalAbove
      if let prevRange = update.previousAbove,
        let prevSlice = marginSlice(prevRange, state: state)
      {
        cursor -= prevSlice.count
        strips.prepend(prevSlice, top: cursor)
      }
      if let curRange = update.above, let frame, let stream = areaStreamRows(curRange) {
        let curSlice = frame.rows(stream, width: width)
        cursor -= curSlice.count
        strips.prepend(curSlice, top: cursor)
      }
    }
    let totalBelow = (update.previousBelow?.count ?? 0) + (update.below?.count ?? 0)
    if let end = stitch.stripsBelow?.upperBound, totalBelow > 0 {
      var cursor = end - totalBelow
      if let prevRange = update.previousBelow,
        let prevSlice = marginSlice(prevRange, state: state)
      {
        strips.append(prevSlice, top: cursor)
        cursor += prevSlice.count
      }
      if let curRange = update.below, let frame, let stream = areaStreamRows(curRange) {
        strips.append(frame.rows(stream, width: width), top: cursor)
      }
    }
    if update.keepFrom != nil || update.keepBefore != nil {
      strips.keep(above: stitch.stripsAbove, below: stitch.stripsBelow)
    }
    state.strips = strips
    if update.dropsHead {
      state.head = nil
      state.headThumbnail = nil
    }
    if update.dropsTail {
      state.tail = nil
      state.tailThumbnail = nil
    }
    // Materialize head/tail only when requested by a confirmed edge. While
    // scrolling they are already present in margins.
    if update.reached == .start, stitch.offersHead,
      let rows = edgeRows(geometry.headRows, frame: frame, state: state)
    {
      state.head = rows
      state.headThumbnail = state.thumbnails?.make(rows)
    }
    if update.reached == .end, stitch.offersTail,
      let rows = edgeRows(geometry.tailRows, frame: frame, state: state)
    {
      state.tail = rows
      state.tailThumbnail = state.thumbnails?.make(rows)
    }
    state.revision += 1
  }

  private func edgeRows(_ rows: Range<Int>, frame: Frame?, state: State) -> LongScreenshotRows? {
    guard !rows.isEmpty else { return nil }
    if let frame, state.stitch?.lastDecision?.rejection == nil {
      return frame.rows(rows, width: geometry.width)
    }
    return state.margins?.slice(rows)
  }

  /// Stream rows for band-relative `rows` bounded within ``LongScreenshotGeometry/areaRows``.
  func areaStreamRows(_ rows: Range<Int>) -> Range<Int>? {
    let band = geometry.bandRows
    let area = geometry.areaRows
    let stream = (band.lowerBound + rows.lowerBound)..<(band.lowerBound + rows.upperBound)
    guard !stream.isEmpty, stream.lowerBound >= area.lowerBound,
      stream.upperBound <= area.upperBound
    else { return nil }
    return stream
  }

  /// Slice of `state.margins` for band-relative `rows` (`0` at `bandRows.lowerBound`).
  func marginSlice(_ rows: Range<Int>, state: State) -> LongScreenshotRows? {
    guard let stream = areaStreamRows(rows) else { return nil }
    return state.margins?.slice(stream)
  }

  /// Records the progress as it stands; true when a hop to the main actor must be scheduled.
  func publish(_ state: inout State) -> Bool {
    guard let stitch = state.stitch else { return false }
    let layout = stitch.layout
    let scale = geometry.scale
    let progress = LongScreenshotProgress(
      height: CGFloat(layout.height) / scale, screens: geometry.screens(layout.height),
      lost: stitch.lost, reachedEnd: stitch.reachedEnd, reachedStart: stitch.reachedStart,
      reachedLimit: stitch.reachedLimit,
      view: CGFloat(layout.view.lowerBound) / scale...CGFloat(layout.view.upperBound) / scale,
      scrolled: stitch.scrolled,
      tail: stitch.offersTail ? (stitch.includesTail ? .included : .excluded) : .none)
    guard let thumbnails = state.thumbnails else { return false }
    let changed =
      state.preview?.revision != state.revision
      || state.preview?.layout.height != layout.height
      || state.preview?.layout.pieces != layout.pieces
    if changed {
      state.preview = LongScreenshotRender.Preview(
        layout: layout, revision: state.revision, scale: thumbnails.scale,
        first: state.firstThumbnail, head: state.headThumbnail, tail: state.tailThumbnail,
        strips: state.strips)
    }
    guard let preview = state.preview, changed || progress != state.published else { return false }
    state.published = progress
    return pending.withLock { value in
      let shouldHop = value == nil
      value = Publication(
        progress: progress, preview: preview,
        publishedAt: value?.publishedAt ?? ProcessInfo.processInfo.systemUptime,
        coalesced: value.map { $0.coalesced + 1 } ?? 0)
      return shouldHop
    }
  }

  func hop(_ needed: Bool) {
    guard needed else { return }
    let changed = changed
    Task { @MainActor in changed() }
  }

  /// The colour space ScreenCaptureKit tagged the frame with: the display's, as screenshots
  /// use. Nil when untagged.
  static func colorSpace(of buffer: CVPixelBuffer) -> CGColorSpace? {
    guard let attachments = CVBufferCopyAttachments(buffer, .shouldPropagate) else { return nil }
    return CVImageBufferCreateColorSpaceFromAttachments(attachments)?.takeRetainedValue()
  }
}
