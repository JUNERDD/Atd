import AICore
import CoreGraphics
import CoreVideo
import Foundation
import Testing

@testable import AIShell

@Suite("Long screenshot delivery and completeness")
struct LongScreenshotRecoveryTests {
  typealias Paper = LongScreenshotReplayTests.Paper

  @Test("A missing strip cannot be exported as a blank band")
  func missingStrip() async throws {
    let page = Paper.buttons
    let engine = try page.engine()
    engine.receive(try page.frame(engine.geometry, at: 0), at: 0)
    engine.request(.down, points: 143, auto: false, at: 0.01)
    engine.receive(try page.frame(engine.geometry, at: 143), at: 0.02)
    guard case .sealed(let parts?) = engine.take() else {
      Issue.record("A continuous scroll should produce an image")
      return
    }
    try #require(!parts.strips.isEmpty)
    let damaged = LongScreenshotRender.Parts(
      layout: parts.layout, first: parts.first, head: parts.head, tail: parts.tail,
      strips: [], space: parts.space)
    let result = await LongScreenshotRender.compose(damaged, pointScale: 1)
    #expect(result == nil)
  }

  @Test("A stalled consumer can release every incoming surface except the one being read")
  func busyWorker() async throws {
    let page = Paper.buttons
    let engine = try page.engine()
    let ingress = LongScreenshotIngress(engine.geometry)
    var backlog: [LongScreenshotIngress.Frame] = []
    // More than the system stream's maximum surface count. Simulate immediate
    // producer reuse after each callback by erasing each returned surface.
    for index in 0...12 {
      let pixels = try page.frame(engine.geometry, at: index * 143)
      let now = ProcessInfo.processInfo.systemUptime
      let staged = ingress.admit(pixels, at: now, arrived: now)
      backlog.append(staged)
      if index == 0 {
        #expect(staged.buffer === pixels)
      } else {
        let privateBuffer = try #require(staged.buffer)
        try #require(privateBuffer !== pixels)
        try #require(CVPixelBufferLockBaseAddress(pixels, []) == kCVReturnSuccess)
        defer { CVPixelBufferUnlockBaseAddress(pixels, []) }
        let base = try #require(CVPixelBufferGetBaseAddress(pixels))
        memset(base, 0, CVPixelBufferGetBytesPerRow(pixels) * CVPixelBufferGetHeight(pixels))
      }
    }
    ingress.close()
    for (index, staged) in backlog.enumerated() {
      let time = Double(index) / 120
      if index > 0 { engine.request(.down, points: 143, auto: false, at: time) }
      engine.receive(try #require(staged.buffer), at: time)
      ingress.processed(staged, wait: 0.2)
    }
    try await page.verify(engine, top: 0, bottom: 12 * 143)
  }

  @Test(
    "Done refuses a disconnected prefix and leaves the stream ready for a verified view",
    arguments: [LongScreenshotDirection.down, .up])
  func reconnect(direction: LongScreenshotDirection) async throws {
    let page = Paper.aliases
    let engine = try page.engine()
    let start = 2_000
    let target = start + (direction == .down ? 1_411 : -1_411)
    engine.receive(try page.frame(engine.geometry, at: start), at: 0)
    // The request and the actual displacement intentionally differ.
    engine.request(direction, points: 972, auto: false, at: 0.01)
    engine.receive(try page.frame(engine.geometry, at: target), at: 0.02)
    engine.tick(at: 0.5)
    let pending = try #require(engine.state.withLock { $0.stitch })
    #expect(pending.position == 0)
    #expect(pending.gap?.hasMotion == true)
    let output = LongScreenshotStream(engine: engine, onStop: { _ in })
    guard case .incomplete = await output.finish() else {
      Issue.record("A prefix alone must not be returned as the long screenshot")
      return
    }
    #expect(engine.autoScrollObservation.started)
    engine.receive(try page.frame(engine.geometry, at: start), at: 0.52)
    let delta = direction == .down ? 137 : -137
    engine.request(direction, points: 137, auto: false, at: 0.53)
    engine.receive(try page.frame(engine.geometry, at: start + delta), at: 0.54)
    try await page.verify(engine, top: min(start, start + delta), bottom: max(start, start + delta))
  }

  @Test("Done respects a reported loss even when the app scales a small wheel input")
  func scaledWheelLoss() async throws {
    let page = Paper.aliases
    let engine = try page.engine()
    engine.receive(try page.frame(engine.geometry, at: 0), at: 0)
    engine.request(.down, points: 35, auto: false, at: 0.01)
    engine.receive(try page.frame(engine.geometry, at: 1_411), at: 0.02)
    engine.tick(at: 0.4)
    #expect(engine.takeProgress()?.progress.lost == .down)
    guard case .incomplete = engine.take() else {
      Issue.record("The reported gap must not export a partial image")
      return
    }
    engine.receive(try page.frame(engine.geometry, at: 0), at: 0.45)
    try await page.verify(engine, top: 0, bottom: 0)
  }

  @Test("A known window contradicts a short repeated title even without wheel events")
  func windowRejectsAlias() async throws {
    let page = Paper.singleTitle
    let window = CGRect(x: 0, y: 0, width: page.selection.width, height: 480)
    let geometry = try #require(
      LongScreenshotGeometry.make(
        selection: page.selection, scrollArea: nil, displaySize: window.size, scale: 1,
        windowColumn: window))
    let engine = LongScreenshotEngine(geometry: geometry, scrollValue: nil, changed: {})
    // Establish that the window column moves with the selection. The next
    // viewport has an identical 53-row heading, but a different body below it.
    engine.receive(try page.frame(geometry, at: 1_440), at: 0)
    engine.receive(try page.frame(geometry, at: 1_536), at: 0.02)
    #expect(engine.autoScrollObservation.position == 96)
    engine.receive(try page.frame(geometry, at: 1_536 + 1_739), at: 0.15)
    #expect(engine.autoScrollObservation.position == 96)
    #expect(engine.state.withLock { $0.stitch?.lastDecision?.rejection != nil })
    try await page.verify(engine, top: 1_440, bottom: 1_536)
  }

  @Test("A short exact divider that repeats inside the viewport is not a page identity")
  func repeatedDivider() async throws {
    let page = Paper.repeatedDivider
    let engine = try page.engine()
    engine.receive(try page.frame(engine.geometry, at: 0), at: 0)
    // The last 30 rows recur at the top after a full jump. There is
    // exactly one ordered suffix but several interior copies of that run.
    engine.receive(try page.frame(engine.geometry, at: 730), at: 0.12)
    #expect(engine.autoScrollObservation.position == 0)
    try await page.verify(engine, top: 0, bottom: 0)
  }

  @Test("An isolated repaint without scrolling is not motion")
  func unrelatedRepaint() throws {
    let page = Paper.aliases
    let engine = try page.engine()
    for (index, position) in [0, 805, 805, 805].enumerated() {
      engine.receive(try page.frame(engine.geometry, at: position), at: Double(index) / 60)
    }
    #expect(!engine.state.withLock { $0.stitch?.gap?.hasMotion == true })
  }
}
