import AICore
import AppKit
import CoreVideo
@_weakLinked import ScreenCaptureKit
import Testing

@testable import AIShell

@Suite("Long screenshot offscreen replay")
struct LongScreenshotReplayTests {
  /// Content depends only on absolute document coordinates. In one fixture the
  /// entire selection repeats and only the margins tell the cards apart.
  enum Paper {
    case repeated, buttons, aliases, singleField, rule, duplicateTail, singleTitle, competingTitle
    case repeatedDivider

    var selection: CGRect {
      switch self {
      case .repeated: CGRect(x: 144, y: 36, width: 480, height: 216)
      case .buttons, .rule: CGRect(x: 0, y: 0, width: 495, height: 216)
      case .aliases, .singleField, .duplicateTail, .singleTitle, .competingTitle, .repeatedDivider:
        CGRect(x: 0, y: 0, width: 783, height: 256)
      }
    }

    func pixel(_ x: Int, _ y: Int) -> UInt32 {
      let row: Int
      switch self {
      case .repeated:
        // The only unique markings use two different colors of equal luminance.
        // Grayscale column detection must not erase the full-color row evidence.
        if !(144..<624).contains(x) {
          let bit = (y >> (x % 12)) & 1
          return bit == 0 ? 0xFF78_5F5A : 0xFF5B_5FA7
        }
        row = y % 72
      case .buttons: row = x >= 336 ? y % 72 : y
      case .rule: row = y < 32 ? 0 : y
      // The next frame's last 40 rows also occur at the start of the prior frame.
      case .duplicateTail: row = (550..<590).contains(y) ? y - 334 : y
      case .singleTitle, .competingTitle:
        let local = self == .singleTitle ? (y % 1_536) - 203 : y % 362
        if (0..<53).contains(local) {
          guard (28..<43).contains(local), (260..<274).contains(x) else { return 0xFFFF_FFFF }
          row = local
        } else {
          row = y
        }
      case .repeatedDivider:
        let within = y % 72
        row = (10..<40).contains(within) ? (within < 25 ? 7 : 13) : y
      case .singleField: row = x / 48 == 5 ? y : y % 1_536
      // A common template with three independent fields that identify the item.
      case .aliases:
        switch x / 48 {
        case 1, 7, 14: row = y
        default: row = y % 1_536
        }
      }
      let color = UInt32(truncatingIfNeeded: (row &* 1_000_003) ^ (x &* 257))
      return 0xFF00_0000 | (color & 0x00FF_FFFF)
    }

    func engine(diagnostics: LongScreenshotDiagnostics? = nil) throws -> LongScreenshotEngine {
      let size = CGSize(width: 815, height: 480)
      let geometry = try #require(
        LongScreenshotGeometry.make(
          selection: selection,
          scrollArea: self == .repeated ? CGRect(origin: .zero, size: size) : nil,
          displaySize: size, scale: 1))
      return LongScreenshotEngine(
        geometry: geometry, scrollValue: nil, diagnostics: diagnostics, changed: {})
    }

    func frame(_ geometry: LongScreenshotGeometry, at y: Int) throws -> CVPixelBuffer {
      var image: CVPixelBuffer?
      let status = CVPixelBufferCreate(
        nil, geometry.streamWidth, geometry.height, kCVPixelFormatType_32BGRA, nil, &image)
      let buffer = try #require(status == kCVReturnSuccess ? image : nil)
      try #require(CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess)
      defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
      let base = try #require(CVPixelBufferGetBaseAddress(buffer))
      let pitch = CVPixelBufferGetBytesPerRow(buffer)
      for r in 0..<geometry.height {
        let p = base.advanced(by: r * pitch).assumingMemoryBound(to: UInt32.self)
        for x in 0..<geometry.streamWidth { p[x] = pixel(x, y + r) }
      }
      return buffer
    }

    func verify(_ engine: LongScreenshotEngine, top: Int, bottom: Int) async throws {
      guard case .sealed(let parts?) = engine.take() else {
        Issue.record("Expected all rows to have joined before export")
        return
      }
      let result = try #require(await LongScreenshotRender.compose(parts, pointScale: 1))
      let width = Int(selection.width)
      let height = bottom - top + Int(selection.height)
      try #require(result.image.width == width && result.image.height == height)
      let context = try #require(
        CGContext(
          data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
          space: parts.space, bitmapInfo: LongScreenshotRows.bitmapInfo.rawValue))
      context.draw(result.image, in: CGRect(x: 0, y: 0, width: width, height: height))
      let data = try #require(context.data)
      for row in 0..<height {
        let actual = data.advanced(by: row * context.bytesPerRow).assumingMemoryBound(
          to: UInt32.self)
        for x in 0..<width
        where actual[x] != pixel(x + Int(selection.minX), top + row + Int(selection.minY)) {
          Issue.record("Unexpected document pixel at (\(x), \(row))")
          return
        }
      }
    }
  }

  /// Inspect the rendered selection border without ordering a window or starting a stream.
  @MainActor
  private func checkViewport(
    _ picture: LongScreenshotPreviewPicture, update: LongScreenshotEngine.Publication,
    expectedTop: CGFloat
  ) throws {
    picture.show(update.progress, preview: update.preview)
    let layers = try #require(picture.layer?.sublayers)
    let document = try #require(layers.first { $0.sublayers?.isEmpty == false })
    let border = try #require(layers.first { $0.borderWidth > 0 })
    try #require(!document.isHidden && !border.isHidden && document.frame.height > 0)
    let top =
      (document.frame.maxY - border.frame.maxY) * update.progress.height / document.frame.height
    #expect(abs(top - expectedTop) < 0.1)
  }

  @MainActor
  @Test("A repeated selection follows its unique surroundings, including fast reversals")
  func repeatedCards() async throws {
    let page = Paper.repeated
    let engine = try page.engine()
    let picture = LongScreenshotPreviewPicture(frame: CGRect(x: 0, y: 0, width: 112, height: 780))
    #expect(LongScreenshotStream.configuration(for: engine.geometry).minimumFrameInterval == .zero)
    let offsets = [0, 72, 144, 432, 720, 432, 144, 0, 288, 576, 864]
    var last = 0
    for (i, y) in offsets.enumerated() {
      let t = Double(i) / 120
      // A new gesture may arrive before the previous scroll finishes presenting.
      if i > 0 { engine.request(.up, points: 72, auto: false, at: t - 0.001) }
      engine.receive(try page.frame(engine.geometry, at: y), at: t)
      let update = try #require(engine.takeProgress())
      last = max(last, y)
      #expect(update.progress.view?.lowerBound == CGFloat(y))
      #expect(update.progress.height == CGFloat(last + 216))
      #expect(update.preview.layout.height == last + 216)
      #expect(update.progress.lost == nil)
      try checkViewport(picture, update: update, expectedTop: CGFloat(y))
    }
    try await page.verify(engine, top: 0, bottom: last)
  }

  @Test("Identical trailing buttons must not become a frozen sidebar")
  func repeatedControls() async throws {
    let page = Paper.buttons
    let engine = try page.engine()
    for (i, y) in [144, 216, 288, 360, 432, 305, 183, 84, 0].enumerated() {
      engine.receive(try page.frame(engine.geometry, at: y), at: Double(i) / 240)
    }
    let latest = try #require(engine.takeProgress())
    #expect(latest.coalesced > 0)
    #expect(latest.progress.view?.lowerBound == 0)
    #expect(latest.progress.height == 648)
    try await page.verify(engine, top: 0, bottom: 432)
  }

  @MainActor
  @Test("A tiny reversal over a vertical rule followed by a fast flick keeps every row")
  func shortOverlap() async throws {
    let page = Paper.rule
    let engine = try page.engine()
    let picture = LongScreenshotPreviewPicture(frame: CGRect(x: 0, y: 0, width: 112, height: 780))
    var top = 12
    var bottom = 12
    // The first reversal exposes identical rows. The large steps leave just
    // 21 rows, with distinct exact details across both halves of the selection.
    for (i, y) in [12, 9, 48, 243, 438, 243, 48].enumerated() {
      // A burst larger than the entire viewport is still allowed to align.
      if i == 3 { engine.request(.down, points: 760, auto: false, at: 0.024) }
      engine.receive(try page.frame(engine.geometry, at: y), at: Double(i) / 120)
      top = min(top, y)
      bottom = max(bottom, y)
      let update = try #require(engine.takeProgress())
      #expect(update.progress.height == CGFloat(bottom - top + 216))
      try checkViewport(picture, update: update, expectedTop: CGFloat(y - top))
    }
    try await page.verify(engine, top: top, bottom: bottom)
  }

  @MainActor
  @Test("A short exact repeat cannot override the document at the proposed position")
  func competingOverlaps() async throws {
    let page = Paper.duplicateTail
    let engine = try page.engine()
    let picture = LongScreenshotPreviewPicture(frame: CGRect(x: 0, y: 0, width: 112, height: 780))
    // At 334 the previous frame supports two exact shifts, +118 and -216.
    // Only the first full view can disprove a return to the top.
    for (i, y) in [0, 216, 334].enumerated() {
      engine.receive(try page.frame(engine.geometry, at: y), at: Double(i) / 120)
      let update = try #require(engine.takeProgress())
      try checkViewport(picture, update: update, expectedTop: CGFloat(y))
    }
    try await page.verify(engine, top: 0, bottom: 334)
  }

  @Test("One identical title may bridge a short overlap but cannot prove a skipped page")
  func repeatedTitle() async throws {
    let page = Paper.singleTitle
    let engine = try page.engine()
    engine.receive(try page.frame(engine.geometry, at: 0), at: 0)
    let before = try #require(engine.takeProgress())
    // Both images start with exactly the same 53 rows. Only one contains
    // the actual next page. A full-screen flick can skip the earlier one.
    engine.request(.down, points: 1_739, auto: false, at: 0.01)
    engine.receive(try page.frame(engine.geometry, at: 1_739), at: 0.02)
    engine.tick(at: 0.4)
    let held = try #require(engine.takeProgress())
    #expect(held.progress.view == before.progress.view)
    #expect(held.progress.height == before.progress.height)
    #expect(held.progress.lost == .down)
    engine.request(.up, points: 1_739, auto: false, at: 0.42)
    engine.receive(try page.frame(engine.geometry, at: 0), at: 0.44)
    engine.request(.down, points: 203, auto: false, at: 0.46)
    engine.receive(try page.frame(engine.geometry, at: 203), at: 0.48)
    try await page.verify(engine, top: 0, bottom: 203)
  }

  @Test("The first flick can resolve a repeating title without a preceding waypoint")
  func firstFlick() async throws {
    let page = Paper.competingTitle
    let engine = try page.engine()
    // The tail repeats the initial title at -203. Several independent
    // features in the first 97 rows establish the true shift of +159.
    for (i, y) in [0, 159].enumerated() {
      engine.receive(try page.frame(engine.geometry, at: y), at: Double(i) / 120)
    }
    let update = try #require(engine.takeProgress())
    #expect(update.progress.view?.lowerBound == 159)
    try await page.verify(engine, top: 0, bottom: 159)
  }

  @Test("Matching controls around one changed filename cannot identify a different card")
  func changedField() async throws {
    let page = Paper.singleField
    let engine = try page.engine()
    engine.receive(try page.frame(engine.geometry, at: 0), at: 0)
    let before = try #require(engine.takeProgress())
    engine.request(.down, points: 218, auto: false, at: 0.01)
    engine.receive(try page.frame(engine.geometry, at: 1_536 + 218), at: 0.02)
    engine.tick(at: 0.4)
    let held = try #require(engine.takeProgress())
    #expect(held.progress.view == before.progress.view)
    #expect(held.progress.height == before.progress.height)
    #expect(held.progress.lost == .down)
    engine.receive(try page.frame(engine.geometry, at: 126), at: 0.45)
    try await page.verify(engine, top: 0, bottom: 126)
  }

  @Test("The scrubbed support archive retains the diagnosis when a capture is cancelled")
  func diagnosticsArchive() throws {
    let directory = FileManager.default.temporaryDirectory.appending(
      path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let url = directory.appending(path: "shell.log")
    let writer = ShellLogWriter(logFileURL: url)
    let log = LongScreenshotDiagnostics(writer: writer, probe: nil)
    let page = Paper.singleField
    let engine = try page.engine(diagnostics: log)
    engine.receive(try page.frame(engine.geometry, at: 0), at: 0)
    engine.request(.down, points: 218, auto: false, at: 0.01)
    engine.receive(try page.frame(engine.geometry, at: 1_754), at: 0.02)
    engine.tick(at: 0.4)
    engine.receive(try page.frame(engine.geometry, at: 126), at: 0.45)
    let ingress = LongScreenshotIngress(engine.geometry)
    let buffer = try page.frame(engine.geometry, at: 126)
    let admitted = ingress.admit(buffer, at: 0.6, arrived: 0.6)
    ingress.processed(admitted, wait: 0.02)
    ingress.close()
    ingress.summary(log)
    engine.discard()
    writer.close(timeout: .seconds(2))

    let zip = directory.appending(path: "diagnostics.zip")
    _ = try DiagnosticsBundleBuilder().buildZipArchive(
      inputs: .init(shellLogFileURL: url), destinationZipURL: zip, temporaryParent: directory)
    let unzip = Process()
    let pipe = Pipe()
    unzip.executableURL = URL(filePath: "/usr/bin/unzip")
    unzip.arguments = ["-p", zip.path(percentEncoded: false), "*/logs/shell.tail.jsonl"]
    unzip.standardOutput = pipe
    try unzip.run()
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    unzip.waitUntilExit()
    try #require(unzip.terminationStatus == 0)
    let text = String(decoding: data, as: UTF8.self)
    for field in [
      "long_screenshot", "event=lost", "event=recovered", "event=rejections", "meanMeasureUs=",
      "lastFrameUs=", "lastDeliveryUs=", "lastBacklogUs=",
      "meanStitchUs=", "event=cancel", "recovered=1", "event=registration", "pendingPt=",
      "windowRows=", "minOverlap=", "blockedGrowth=", "event=discontinuity", "priorWorkUs=",
      "event=ingress", "maxDeliveryUs=", "maxWaitUs=20000", "pressure=0",
    ] {
      #expect(text.contains(field))
    }
  }

  @MainActor
  @Test("A missing page cannot append a repeated template or send the viewport to the start")
  func disconnectedFrame() async throws {
    let page = Paper.aliases
    let engine = try page.engine()
    let picture = LongScreenshotPreviewPicture(frame: CGRect(x: 0, y: 0, width: 112, height: 780))
    for (i, y) in [0, 110, 223, 389, 541, 688].enumerated() {
      engine.receive(try page.frame(engine.geometry, at: y), at: Double(i) / 75)
    }
    let before = try #require(engine.takeProgress())
    #expect(before.progress.view?.lowerBound == 688)
    try checkViewport(picture, update: before, expectedTop: 688)
    engine.request(.up, points: 340, auto: false, at: 0.1)
    engine.receive(try page.frame(engine.geometry, at: 688 + 1_536 + 57), at: 0.11)
    engine.tick(at: 0.46)
    let held = try #require(engine.takeProgress())
    #expect(held.progress.lost == .up)
    #expect(held.progress.view == before.progress.view)
    #expect(held.progress.height == before.progress.height)
    try checkViewport(picture, update: held, expectedTop: 688)
    engine.request(.up, points: 136, auto: false, at: 0.48)
    engine.receive(try page.frame(engine.geometry, at: 552), at: 0.49)
    let recovered = try #require(engine.takeProgress())
    #expect(recovered.progress.view?.lowerBound == 552)
    #expect(recovered.progress.lost == nil)
    try checkViewport(picture, update: recovered, expectedTop: 552)
    try await page.verify(engine, top: 0, bottom: 688)
  }
}
