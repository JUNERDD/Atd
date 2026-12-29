import AICore
import AppKit
@_weakLinked import ScreenCaptureKit

/// The capture engine of one long screenshot's live phase: frames of the selection from one
/// ScreenCaptureKit stream (decision D2), stitched into one tall image while the page scrolls
/// (D3), Atd's own scrolling on request (D4, ``startAutoScroll()``), and the page's ends (D6).
/// No interface: the capture session drives it and shows ``progress``.
///
/// The stream reads the selection's columns over the vertical union of the selection and the
/// scroll area, keeping the same Atd windows as the frozen image, at the display's own pixels.
/// Each frame's rows that the image lacks are copied out at once, so no frame is held; full
/// chunks of rows are compressed. ``finish()`` puts the image together and ``cancel()`` drops
/// it; after either, nothing of it stays.
@MainActor
final class LongScreenshotCapture {
  let target: Target
  let diagnostics: LongScreenshotDiagnostics
  /// Called on the main actor whenever ``progress`` changes.
  var onChange: ((LongScreenshotProgress) -> Void)?
  /// The stream stopped on its own (permission revoked, display gone); the session ends the
  /// phase. What was stitched can still be finished.
  var onStop: (((any Error)?) -> Void)?
  private(set) var progress: LongScreenshotProgress

  private var engine: LongScreenshotEngine? { output?.engine }
  private var stream: SCStream?
  private(set) var output: LongScreenshotStream?
  /// ``start()`` ran, once.
  private var started = false
  /// ``finish()`` or ``cancel()`` ran: nothing more is captured.
  private(set) var ended = false
  var autoScroll: Task<Void, Never>?
  private(set) var finishing = false
  var autoScrollWait: Task<Void, any Error>?
  var edgeCheck: Task<Void, Never>?
  let autoScroller = LongScreenshotAutoScroller()
  /// Unobstructed Quartz point inside the scrollable band; falls back to the band's geometric
  /// centre when nil.
  var scrollLocation: (() -> CGPoint?)?
  /// True once a direct (non-momentum) user scroll occurred in the current manual window.
  var acceptsUserMomentum = false
  var startupScrolls: [LongScreenshotEngine.StartupScroll] = []
  private(set) var preview: LongScreenshotRender.Preview?
  private var preparingPreview = false
  private var previewTiming = LongScreenshotDiagnostics.PreviewTiming()
  private let startedAt = Date()

  init(target: Target, diagnostics: LongScreenshotDiagnostics) {
    self.target = target
    self.diagnostics = diagnostics
    let screen = target.scrollArea?.height ?? target.selection.height
    progress = LongScreenshotProgress(
      height: target.selection.height, screens: Double(target.selection.height / max(1, screen)))
  }

  /// Adds the scroll area's part below the selection to the image once the page's end offers it
  /// (``LongScreenshotProgress/tail``), or takes it out again.
  func includeTail(_ included: Bool) {
    guard !ended else { return }
    output?.enqueue { $0.includeTail(included) }
  }

  /// The live selection already passes input to the app. The frozen
  /// frame anchors any movement during stream startup.
  func start(original: CGImage?, prepared: SCContentFilter?) async throws {
    guard !started, !ended else { return }
    started = true
    diagnostics.event(
      "begin",
      "area=\(target.scrollArea != nil) window=\(target.windowID != nil) hint=\(target.scrollValue != nil)"
        + " prepared=\(prepared != nil) input=passive")
    let filter: SCContentFilter
    if let prepared {
      filter = prepared
    } else {
      filter = try await discoverDisplay()
      guard !ended else { return }
    }
    guard
      let geometry = LongScreenshotGeometry.make(
        selection: target.selection, scrollArea: target.scrollArea,
        displaySize: target.displayFrame.size, scale: CGFloat(filter.pointPixelScale),
        windowColumn: target.windowColumn)
    else { throw StartError.displayUnavailable }
    let engine = LongScreenshotEngine(
      geometry: geometry, scrollValue: target.scrollValue,
      diagnostics: diagnostics,
      original: original.flatMap { image in
        let scale = geometry.scale
        let width = Int((target.displayFrame.width * scale).rounded())
        let height = Int((target.displayFrame.height * scale).rounded())
        return image.width == width && image.height == height ? image : nil
      },
      startupScrolls: startupScrolls,
      changed: { [weak self] in self?.deliver() })
    startupScrolls.removeAll()
    let output = LongScreenshotStream(
      engine: engine, onStop: { [weak self] error in self?.streamStopped(error) })
    let configuration = LongScreenshotStream.configuration(for: geometry)
    diagnostics.event(
      "stream",
      "rate=native depth=\(configuration.queueDepth) width=\(geometry.streamWidth) height=\(geometry.height)"
        + " windowContext=\(geometry.usesWindowColumn)",
      live: false)
    let stream = SCStream(filter: filter, configuration: configuration, delegate: output)
    do {
      try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: output.queue)
    } catch {
      throw Self.refusal(error)
    }
    self.stream = stream
    self.output = output
    output.enqueue { $0.prepareSelection() }
    do {
      try await stream.startCapture()
      if !ended { diagnostics.event("ready", live: false) }
    } catch {
      if self.stream === stream {
        output.discard()
        drop()
      }
      throw Self.refusal(error)
    }
    // Cancelled while the stream started: cancel() already dropped it; stop what it began.
    if ended {
      try? await stream.stopCapture()
      return
    }
  }

  /// Stops capturing and composes the image: the display's own pixels, scaled down uniformly to
  /// at most ``LongScreenshotExportRules/maxPixelWidth`` wide (its `scale` then says so); nil
  /// when nothing was captured, or when its memory cannot be had (it is bounded:
  /// ``LongScreenshotGeometry/maxRows``).
  func finish() async -> LongScreenshotImage? {
    guard !ended, !finishing else { return nil }
    let began = ProcessInfo.processInfo.systemUptime
    finishing = true
    let geometry = engine?.geometry
    let stream = self.stream
    let output = self.output
    stopAutoScroll()
    let handoff = await output?.finish() ?? .sealed(nil)
    guard !ended else { return nil }
    guard case .sealed(let parts) = handoff else {
      finishing = false
      return nil
    }
    end()
    // The engine has transferred its pixels to the compositor. Detach
    // the only consumer before publishing, so WindowServer can finish
    // tearing down this session independently of the next screenshot.
    let drained = ProcessInfo.processInfo.systemUptime
    let detached = output?.detach(from: stream) ?? false
    let rendering = ProcessInfo.processInfo.systemUptime
    close(stream, keeping: output)
    guard let parts, let geometry else {
      diagnostics.event("no_image")
      return nil
    }
    let image = await LongScreenshotRender.compose(parts, pointScale: geometry.scale)
    let rendered = ProcessInfo.processInfo.systemUptime
    diagnostics.completion(
      began: began, drained: drained,
      rendering: rendering, rendered: rendered, detached: detached)
    guard let composed = image else {
      diagnostics.event("no_image")
      return nil
    }
    return LongScreenshotImage(
      image: composed.image, scale: composed.scale, appName: target.appName,
      windowTitle: target.windowTitle, capturedAt: startedAt,
      screenHeight: CGFloat(geometry.screenRows) / geometry.scale)
  }

  /// Stops and drops every frame and strip (idempotent).
  func cancel() {
    guard !ended else { return }
    if output == nil { diagnostics.event("cancel_before_stream") }
    output?.discard()
    let stream = self.stream
    let output = self.output
    end()
    close(stream, keeping: output)
  }

  // MARK: Private

  private func close(_ stream: SCStream?, keeping output: LongScreenshotStream?) {
    Task { [diagnostics] in
      guard let stream else { return }
      let start = ProcessInfo.processInfo.systemUptime
      let success = (try? await stream.stopCapture()) != nil
      withExtendedLifetime(output) {}
      let elapsed = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
      diagnostics.event("stream_stop", "stopMs=\(elapsed) success=\(success)", live: false)
    }
  }

  /// Ends the phase on this side: no more frames, scrolling or callbacks into the engine.
  private func end() {
    ended = true
    stopAutoScroll()
    autoScroller.stop()
    edgeCheck?.cancel()
    edgeCheck = nil
    scrollLocation = nil
    acceptsUserMomentum = false
    drop()
  }

  private func drop() {
    stream = nil
    output = nil
    preview = nil
    previewTiming.summary(diagnostics)
  }

  /// Prepare one snapshot at a time. During a slow draw, the worker
  /// keeps registering every source frame and replaces only the pending
  /// presentation. The viewport and pixels always share one revision.
  private func deliver() {
    guard !ended, !preparingPreview, let update = engine?.takeProgress() else { return }
    autoScrollWait?.cancel()
    guard preview !== update.preview else {
      present(update, raster: 0)
      return
    }
    preparingPreview = true
    Task { [weak self] in
      let start = ProcessInfo.processInfo.systemUptime
      let ready = await update.preview.prepare()
      guard let self, !ended else { return }
      preparingPreview = false
      if ready {
        present(update, raster: ProcessInfo.processInfo.systemUptime - start)
      } else {
        diagnostics.event("preview_unavailable")
      }
      deliver()
    }
  }

  private func present(_ update: LongScreenshotEngine.Publication, raster: Double) {
    let start = ProcessInfo.processInfo.systemUptime
    var next = update.progress
    next.autoScrolling = autoScroll != nil
    let changed = preview !== update.preview
    preview = update.preview
    publish(next, previewChanged: changed)
    previewTiming.record(
      queued: start - update.publishedAt - raster, raster: raster, coalesced: update.coalesced,
      work: ProcessInfo.processInfo.systemUptime - start, changed: changed)
  }

  func publish(_ next: LongScreenshotProgress, previewChanged: Bool = false) {
    guard previewChanged || next != progress else { return }
    progress = next
    onChange?(next)
  }

  private func streamStopped(_ error: any Error) {
    guard !ended else { return }
    diagnostics.event("stream_stopped")
    stopAutoScroll()
    onStop?(error)
  }
}
