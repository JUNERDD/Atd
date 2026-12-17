import AICore
import CoreMedia
import Foundation
@_weakLinked import ScreenCaptureKit
import Synchronization

/// The delivery queue orders samples and the end fence. The processing queue
/// serializes engine work. Input carries its own clock, independent of SCK backlog.
nonisolated final class LongScreenshotStream: NSObject, SCStreamOutput, SCStreamDelegate,
  Sendable
{
  let queue = DispatchSerialQueue(label: "com.junerdd.ai.long-screenshot", qos: .userInitiated)
  private let worker = DispatchQueue(
    label: "com.junerdd.ai.long-screenshot.stitch", qos: .userInitiated,
    autoreleaseFrequency: .workItem)
  private let ingress: LongScreenshotIngress
  let engine: LongScreenshotEngine
  private let onStop: @MainActor @Sendable (any Error) -> Void

  init(engine: LongScreenshotEngine, onStop: @escaping @MainActor @Sendable (any Error) -> Void) {
    self.engine = engine
    ingress = LongScreenshotIngress(engine.geometry)
    self.onStop = onStop
  }

  /// The stream for `geometry`: its source rect at the display's own pixels (no scaling, so
  /// equal pixels stay equal from frame to frame), BGRA, SDR, without the cursor, in the
  /// display's colour space as screenshots are (``DisplayFreezer``). Request every available
  /// display update. Dropping an intermediate frame can remove the only overlap in a fast flick.
  static func configuration(for geometry: LongScreenshotGeometry) -> SCStreamConfiguration {
    let configuration = SCStreamConfiguration()
    configuration.width = geometry.streamWidth
    configuration.height = geometry.height
    configuration.sourceRect = geometry.sourceRect
    configuration.minimumFrameInterval = .zero
    // Absorb short processing spikes within ScreenCaptureKit's eight-surface limit.
    // Keep the queue near 96 MiB or less on large Retina selections where possible.
    let surfaceBytes = geometry.streamWidth * geometry.height * 4
    configuration.queueDepth = min(8, max(3, (96 * 1024 * 1024) / surfaceBytes))
    configuration.pixelFormat = kCVPixelFormatType_32BGRA
    configuration.captureDynamicRange = .SDR
    configuration.captureResolution = .best
    configuration.preservesAspectRatio = false
    configuration.showsCursor = false
    return configuration
  }

  func stream(
    _ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
    of type: SCStreamOutputType
  ) {
    guard !ingress.closed else { return }
    guard type == .screen, sampleBuffer.isValid,
      let status = RecordingSamples.status(of: sampleBuffer)
    else { return invalid() }
    // Translate the stream's host timestamp onto the request clock. A queued frame
    // from before a wheel event must not be taken as the response to that event.
    let now = ProcessInfo.processInfo.systemUptime
    let pts = sampleBuffer.presentationTimeStamp
    let delay =
      pts.isNumeric && pts.seconds > 0 ? max(0, RecordingSamples.hostNow - pts.seconds) : 0
    let time = now - delay
    switch status {
    case .complete:
      guard let buffer = sampleBuffer.imageBuffer else { return invalid() }
      let admitted = ingress.admit(buffer, at: time, arrived: now)
      let staged = ProcessInfo.processInfo.systemUptime
      worker.async { [self] in
        let wait = ProcessInfo.processInfo.systemUptime - staged
        defer { ingress.processed(admitted, wait: wait) }
        guard let buffer = admitted.buffer else {
          ingress.invalid()
          return engine.skippedFrame()
        }
        engine.receive(buffer, at: time, delay: delay)
      }
    case .idle:
      // Nothing changed on screen: as good as a frame showing the page where it was.
      ingress.idle(at: time)
      worker.async { [engine] in engine.idle(at: time) }
    case .blank, .suspended:
      invalid()
    case .started, .stopped: break
    @unknown default:
      break
    }
  }

  private func invalid() {
    ingress.invalid()
    worker.async { [engine] in engine.skippedFrame() }
  }

  func request(_ direction: LongScreenshotDirection, points: CGFloat, auto: Bool, at time: Double) {
    // A blocked admission must not also hide the scroll that explains
    // the first frame after a delivery gap. Edges pairs events with the
    // presentation timestamp and keeps the future tail for later frames.
    ingress.requested(at: time)
    worker.async { [engine] in
      engine.request(direction, points: points, auto: auto, at: time)
    }
  }

  /// Sequence control operations with delivered frames. Never make the main thread
  /// wait on a registration or a full chunk being compressed.
  func enqueue(_ action: @escaping @Sendable (LongScreenshotEngine) -> Void) {
    queue.async { [worker, engine] in
      worker.async { action(engine) }
    }
  }

  func query<Value: Sendable>(_ read: @escaping @Sendable (LongScreenshotEngine) -> Value)
    async -> Value
  {
    await withCheckedContinuation { continuation in
      enqueue { engine in continuation.resume(returning: read(engine)) }
    }
  }

  func observation() async -> LongScreenshotAutoScroll.Observation {
    await query { engine in
      engine.tick(at: ProcessInfo.processInfo.systemUptime)
      return engine.autoScrollObservation
    }
  }

  /// Detaching does not determine the result. Admission is closed
  /// before export, so no callback can mutate the transferred rows.
  @MainActor
  func detach(from stream: SCStream?) -> Bool {
    guard ingress.closed, let stream else { return false }
    do {
      try stream.removeStreamOutput(self, type: .screen)
      return true
    } catch {
      return false
    }
  }

  func discard() {
    queue.async { [worker, ingress, engine] in
      ingress.close()
      worker.async {
        ingress.summary(engine.diagnostics)
        engine.discard()
      }
    }
  }

  /// Fence the two serial queues at the click. No timer, extra
  /// screenshot or stream shutdown lies on the path to a result.
  /// On failure the next real frame can still close the gap.
  func finish() async -> LongScreenshotEngine.Handoff {
    await withCheckedContinuation { continuation in
      queue.async { [worker, ingress, engine] in
        let result = worker.sync { engine.take() }
        if case .sealed = result {
          ingress.close()
          ingress.summary(engine.diagnostics)
        }
        continuation.resume(returning: result)
      }
    }
  }

  /// The system's stop (the screen-sharing menu's Stop, a revoked grant, a display gone); never
  /// called for the capture's own `stopCapture`.
  func stream(_ stream: SCStream, didStopWithError error: any Error) {
    let onStop = onStop
    Task { @MainActor in onStop(error) }
  }
}
