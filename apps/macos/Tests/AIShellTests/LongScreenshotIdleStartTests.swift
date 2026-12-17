import AICore
import CoreGraphics
import Testing

@testable import AIShell

extension LongScreenshotReplayTests {
  private func idleEngine(_ paper: Paper) throws -> LongScreenshotEngine {
    let geometry = try paper.engine().geometry
    let context = try #require(
      CGContext(
        data: nil, width: geometry.streamWidth, height: geometry.height, bitsPerComponent: 8,
        bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: LongScreenshotRows.bitmapInfo.rawValue))
    let data = try #require(context.data)
    for row in 0..<geometry.height {
      let actual = data.advanced(by: row * context.bytesPerRow).assumingMemoryBound(to: UInt32.self)
      for x in 0..<geometry.streamWidth { actual[x] = paper.pixel(x, row) }
    }
    let image = try #require(context.makeImage())
    return LongScreenshotEngine(
      geometry: geometry, scrollValue: nil, original: image, changed: {}
    )
  }

  @Test("Idle-only startup publishes the selection once and exports its actual pixels")
  func idleOnly() async throws {
    let page = Paper.buttons
    let engine = try idleEngine(page)
    engine.idle(at: 1)
    let first = try #require(engine.takeProgress())
    #expect(first.progress.view?.lowerBound == 0)
    #expect(first.preview.layout.height == Int(page.selection.height))
    #expect(engine.autoScrollObservation.started)
    for i in 1...60 { engine.idle(at: 1 + Double(i) / 30) }
    #expect(engine.takeProgress() == nil)
    try await page.verify(engine, top: 0, bottom: 0)
  }

  @Test(
    "Motion before and after the first idle sample preserves the starting rows",
    arguments: [true, false])
  func idleThenScroll(early: Bool) async throws {
    let page = Paper.buttons
    let engine = try idleEngine(page)
    if early { engine.request(.down, points: 97, auto: false, at: 0.99) }
    engine.idle(at: 1)
    #expect(engine.autoScrollObservation.started)
    if !early { engine.request(.down, points: 97, auto: false, at: 1.01) }
    engine.receive(try page.frame(engine.geometry, at: 97), at: 1.02)
    let last = try #require(engine.takeProgress())
    #expect(last.progress.view?.lowerBound == 97)
    #expect(last.progress.lost == nil)
    try await page.verify(engine, top: 0, bottom: 97)
  }

  @Test("An unrelated first live page replaces a provisional selection without lengthening it")
  func idleThenRepaint() async throws {
    let engine = try idleEngine(.buttons)
    engine.idle(at: 1)
    _ = try #require(engine.takeProgress())
    let live = Paper.rule
    engine.receive(try live.frame(engine.geometry, at: 380), at: 1.02)
    let latest = try #require(engine.takeProgress())
    #expect(latest.progress.view?.lowerBound == 0)
    #expect(latest.progress.lost == nil)
    try await live.verify(engine, top: 380, bottom: 380)
  }
}
