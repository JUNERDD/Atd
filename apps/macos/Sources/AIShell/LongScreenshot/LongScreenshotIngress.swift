import AICore
import CoreVideo
import Foundation
import Synchronization

/// Only the worker's first frame can pin a system surface. A producer that
/// overtakes it detaches the pixels immediately. Account for actual retained
/// bytes so a slow worker doesn't stall ScreenCaptureKit after a few large frames.
nonisolated final class LongScreenshotIngress: Sendable {
  /// Both cases are read-only. Private rows are materialized on the worker,
  /// never by the capture callback. Color metadata follows the pixels.
  enum Frame: @unchecked Sendable {
    case surface(CVPixelBuffer)
    case owned(Int, LongScreenshotStrips.Sealed, CFDictionary?)

    var buffer: CVPixelBuffer? {
      switch self {
      case .surface(let buffer): return buffer
      case .owned(_, let storage, let attachments):
        guard let rows = storage.unpack() else { return nil }
        let pixels = rows.data as NSData
        let owner = Unmanaged.passRetained(pixels)
        var buffer: CVPixelBuffer?
        let result = CVPixelBufferCreateWithBytes(
          nil, rows.width, rows.count, kCVPixelFormatType_32BGRA,
          UnsafeMutableRawPointer(mutating: pixels.bytes), rows.bytesPerRow,
          { owner, _ in
            if let owner { Unmanaged<NSData>.fromOpaque(owner).release() }
          }, owner.toOpaque(), nil, &buffer)
        guard result == kCVReturnSuccess, let buffer else {
          owner.release()
          return nil
        }
        if let attachments { CVBufferSetAttachments(buffer, attachments, .shouldPropagate) }
        return buffer
      }
    }
  }

  /// One producer, independent compression and consumption. The first to
  /// finish returns its bytes. A late compression must never grant credit
  /// for a frame that has already left the queue.
  private final class Reserve: @unchecked Sendable {
    static let bytes = 96 * 1024 * 1024
    static let limit = 96
    private let condition = NSCondition()
    private var pending: [Int: Int] = [:]
    private var used = 0
    private var peak = 0
    private var packed = 0

    func claim(_ id: Int, bytes: Int) -> (waited: Bool, compress: Bool) {
      condition.lock()
      defer { condition.unlock() }
      var waited = false
      while used + bytes > Self.bytes || pending.count >= Self.limit {
        waited = true
        condition.wait()
      }
      used += bytes
      peak = max(peak, used)
      pending[id] = bytes
      // A short handoff should cost just one copy. Begin packing early
      // enough that a large display still has room for the next frame.
      return (waited, pending.count > 1 || used + bytes > Self.bytes)
    }

    func shrink(_ id: Int, to bytes: Int) {
      condition.lock()
      defer { condition.unlock() }
      guard let previous = pending[id], bytes < previous else { return }
      used -= previous - bytes
      if bytes > 0 {
        pending[id] = bytes
        packed += 1
      } else {
        pending.removeValue(forKey: id)
      }
      condition.signal()
    }

    var summary: String {
      condition.lock()
      defer { condition.unlock() }
      return " packed=\(packed) peakBytes=\(peak) budgetBytes=\(Self.bytes)"
    }
  }

  private struct Counters: Sendable {
    var outstanding = 0
    var peak = 0
    var complete = 0
    var copied = 0
    var pressure = 0
    var copyFailures = 0
    var invalid = 0
    var maxDelivery = 0
    var maxWait = 0
    var maxStage = 0
    var maxMovingGap = 0
    var requestedAt: Double?
    var idle = 0
    var closed = false
  }

  private let counts = Mutex(Counters())
  private let reserve = Reserve()
  private let surface = DispatchSemaphore(value: 1)
  private let width: Int
  private let height: Int

  init(_ geometry: LongScreenshotGeometry) {
    width = geometry.streamWidth
    height = geometry.height
  }

  var closed: Bool { counts.withLock { $0.closed } }

  func admit(_ buffer: CVPixelBuffer, at time: Double, arrived: Double) -> Frame {
    let id = counts.withLock { c in
      c.complete += 1
      c.maxDelivery = max(c.maxDelivery, Int((arrived - time) * 1_000_000))
      if let requested = c.requestedAt, time >= requested {
        c.maxMovingGap = max(c.maxMovingGap, Int((time - requested) * 1_000_000))
        c.requestedAt = nil
      }
      return c.complete
    }
    let frame: Frame
    if surface.wait(timeout: .now()) == .success {
      frame = .surface(buffer)
    } else {
      frame = detach(buffer, id: id)
    }
    let elapsed = ProcessInfo.processInfo.systemUptime - arrived
    counts.withLock { c in
      c.outstanding += 1
      c.peak = max(c.peak, c.outstanding)
      c.maxStage = max(c.maxStage, Int(elapsed * 1_000_000))
      if case .owned = frame { c.copied += 1 }
    }
    return frame
  }

  func processed(_ frame: Frame, wait: Double) {
    counts.withLock { c in
      c.outstanding -= 1
      c.maxWait = max(c.maxWait, Int(wait * 1_000_000))
    }
    switch frame {
    case .surface: surface.signal()
    case .owned(let id, _, _): reserve.shrink(id, to: 0)
    }
  }

  /// Exclude the pause between gestures and samples queued before a request.
  func requested(at time: Double) {
    counts.withLock { if $0.requestedAt == nil { $0.requestedAt = time } }
  }

  func idle(at time: Double) {
    counts.withLock { c in
      c.idle += 1
      if let requested = c.requestedAt, time >= requested { c.requestedAt = nil }
    }
  }

  func invalid() { counts.withLock { $0.invalid += 1 } }

  func close() { counts.withLock { $0.closed = true } }

  func summary(_ log: LongScreenshotDiagnostics?) {
    let c = counts.withLock { $0 }
    log?.event(
      "ingress",
      "complete=\(c.complete) invalid=\(c.invalid) peak=\(c.peak) capacity=\(1 + Reserve.limit)"
        + " copied=\(c.copied) copyFailures=\(c.copyFailures) pressure=\(c.pressure)"
        + " maxDeliveryUs=\(c.maxDelivery) maxStageUs=\(c.maxStage) maxWaitUs=\(c.maxWait)"
        + " idle=\(c.idle) maxInputGapUs=\(c.maxMovingGap)"
        + reserve.summary, live: false)
  }

  private func detach(_ buffer: CVPixelBuffer, id: Int) -> Frame {
    let size = width * height * 4
    if size <= Reserve.bytes {
      let claim = reserve.claim(id, bytes: size)
      if claim.waited { counts.withLock { $0.pressure += 1 } }
      if let rows = copy(buffer) {
        let storage = LongScreenshotStrips.Sealed(rows, compress: claim.compress) {
          [reserve] bytes in reserve.shrink(id, to: bytes)
        }
        return .owned(id, storage, CVBufferCopyAttachments(buffer, .shouldPropagate))
      }
      reserve.shrink(id, to: 0)
      counts.withLock { $0.copyFailures += 1 }
    } else {
      counts.withLock { $0.pressure += 1 }
    }
    // Keep the real frame on allocation/lock failure. The worker
    // releases its surface independently of the delivery queue.
    surface.wait()
    return .surface(buffer)
  }

  private func copy(_ buffer: CVPixelBuffer) -> LongScreenshotRows? {
    guard CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
      CVPixelBufferGetWidth(buffer) == width, CVPixelBufferGetHeight(buffer) == height,
      CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess
    else { return nil }
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
    return LongScreenshotRows(
      copying: 0..<height, of: base, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), width: width)
  }
}
