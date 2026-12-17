import AICore
import CoreGraphics
import CoreVideo
import Foundation

nonisolated extension LongScreenshotEngine {
  struct Frozen: Sendable {
    let space: CGColorSpace
    let first: LongScreenshotRows
    let band: LongScreenshotSignature
    let area: LongScreenshotSignature?
  }

  /// The original selection is a real first observation. Populate it
  /// once, while ScreenCaptureKit is starting, even on an idle display.
  func prepareSelection() {
    let image = state.withLock { state -> CGImage? in
      guard !state.stopped, state.stitch == nil else { return nil }
      defer { state.original = nil }
      return state.original
    }
    guard let image, let frozen = freeze(image) else { return }
    let seed = prepareInitial(frozen.first, space: frozen.space)
    let stitch = LongScreenshotStitch(
      geometry: geometry, first: frozen.band, firstArea: frozen.area, scrollValue: scrollValue)
    let notify = state.withLock { state in
      guard !state.stopped, state.stitch == nil else { return false }
      state.provisional = state.startupScrolls.isEmpty
      start(&state, seed: seed, stitch: stitch)
      diagnostics?.event("initial_selection", "provisional=\(state.provisional)", live: false)
      return publish(&state)
    }
    hop(notify)
  }

  /// If the app repainted behind the selection before the first live
  /// sample, use its current pixels. Never replace a moving anchor or
  /// forget a gesture that was already observed during startup.
  func startLive(
    _ state: inout State, frame: Frame, buffer: CVPixelBuffer, band: LongScreenshotSignature,
    area: LongScreenshotSignature?
  ) {
    let space = Self.colorSpace(of: buffer) ?? CGColorSpaceCreateDeviceRGB()
    let first = frame.rows(0..<geometry.height, width: geometry.width)
    let stitch = LongScreenshotStitch(
      geometry: geometry, first: band, firstArea: area, scrollValue: scrollValue)
    start(&state, seed: prepareInitial(first, space: space), stitch: stitch)
  }

  private func freeze(_ original: CGImage) -> Frozen? {
    let scale = geometry.scale
    let rect = geometry.sourceRect.applying(CGAffineTransform(scaleX: scale, y: scale))
    let bounds = CGRect(x: 0, y: 0, width: geometry.streamWidth, height: geometry.height)
    // ScreenCaptureKit can tag the still and stream with different profiles
    // even when their BGRA samples agree. Preserve the still's encoded values.
    guard let crop = original.cropping(to: rect), crop.width == geometry.streamWidth,
      crop.height == geometry.height, let space = crop.colorSpace, space.model == .rgb,
      let canvas = CGContext(
        data: nil, width: crop.width, height: crop.height,
        bitsPerComponent: 8, bytesPerRow: 0, space: space,
        bitmapInfo: LongScreenshotRows.bitmapInfo.rawValue), let pixels = canvas.data
    else { return nil }
    canvas.draw(crop, in: bounds)
    defer { withExtendedLifetime(canvas) {} }
    guard let (band, area) = signatures(pixels, bytesPerRow: canvas.bytesPerRow) else {
      return nil
    }
    let first = LongScreenshotRows(
      copying: 0..<geometry.height, of: pixels.advanced(by: geometry.imageColumns.lowerBound * 4),
      bytesPerRow: canvas.bytesPerRow, width: geometry.width)
    return Frozen(space: space, first: first, band: band, area: area)
  }
}
