import CoreGraphics
import Testing

@testable import AICore

@Suite("Long screenshot registration across sparse regions and missed frames")
struct LongScreenshotContinuityTests {
  private func geometry() throws -> LongScreenshotGeometry {
    try #require(
      LongScreenshotGeometry.make(
        selection: CGRect(x: 0, y: 0, width: 320, height: 239), scrollArea: nil,
        displaySize: CGSize(width: 320, height: 720), scale: 1))
  }

  private func frame(
    _ top: Int, rows: Int = 239, key: (Int) -> Int = { $0 }
  ) -> LongScreenshotSignature {
    let columns = 305
    let segments = LongScreenshotSignature.segmentCount(columns: columns)
    var values: [UInt64] = []
    var informative: [Bool] = []
    for y in top..<(top + rows) {
      let id = key(y)
      for x in 0..<segments {
        values.append(UInt64(id * segments + x))
        informative.append(id != 0)
      }
    }
    return LongScreenshotSignature(
      rows: rows, segments: segments, cells: values, informative: informative,
      columns: (0..<columns).map { UInt64(top * columns + $0) },
      columnsInformative: [Bool](repeating: true, count: columns))
  }

  @Test(
    "A 32-row overlap with one boundary survives a drag and a scaled wheel",
    arguments: [0, 70, 100])
  func sparseEdge(percentage: Int) throws {
    func page(_ y: Int) -> LongScreenshotSignature {
      frame(y) { row in
        switch row {
        case 360..<416: 900
        case 416..<450: 0
        default: row + 1
        }
      }
    }
    var stitch = LongScreenshotStitch(geometry: try geometry(), first: page(0), scrollValue: nil)
    for (step, position) in [138, 208, 415, 623, 692].enumerated() {
      let time = Double(step + 1) / 60
      if percentage != 0 {
        let points = CGFloat((position - stitch.position) * percentage) / 100
        stitch.request(.down, points: points, auto: false, at: time - 0.001)
      }
      _ = stitch.add(page(position), at: time)
      #expect(stitch.layout.view.lowerBound == position)
      #expect(stitch.imageRows == position + 239)
    }
  }

  @Test("A document and attachment with only the date changed retain the full page advance")
  func nearIdenticalCards() throws {
    let page = CGRect(x: 0, y: 0, width: 320, height: 1_152)
    let selection = CGRect(x: 0, y: 98, width: 320, height: 804)
    let g = try #require(
      LongScreenshotGeometry.make(
        selection: selection, scrollArea: page, displaySize: page.size, scale: 1))
    func key(_ y: Int) -> Int {
      let row = y % 864
      return (24..<38).contains(row) || (613..<627).contains(row) ? 10_000 + y : row + 1
    }
    func band(_ y: Int) -> LongScreenshotSignature { frame(y + 98, rows: 804, key: key) }
    func area(_ y: Int) -> LongScreenshotSignature { frame(y, rows: 1_152, key: key) }
    var stitch = LongScreenshotStitch(
      geometry: g, first: band(0), firstArea: area(0), scrollValue: nil)
    for (i, y) in [350, 705, 1_752, 2_674, 3_227].enumerated() {
      let prior = stitch.position
      let time = Double(i + 1) / 60
      stitch.request(.down, points: CGFloat(y - prior), auto: false, at: time - 0.001)
      _ = stitch.add(band(y), area: area(y), previousAreaPosition: prior, at: time)
      #expect(stitch.position == y)
      #expect(stitch.imageRows == y + 804)
    }
  }

  @Test("A featureless or periodically repeating band cannot prove a new strip")
  func ambiguousBand() throws {
    for uniform in [false, true] {
      func page(_ top: Int) -> LongScreenshotSignature {
        frame(top) { uniform ? 0 : 1 + ($0 / 12) % 2 }
      }
      var stitch = LongScreenshotStitch(geometry: try geometry(), first: page(0), scrollValue: nil)
      stitch.request(.down, points: 84, auto: false, at: 0.01)
      _ = stitch.add(page(84), at: 0.02)
      #expect(stitch.imageRows == 239)
      #expect(stitch.position == 0)
    }
  }

  @Test("A short reverse match cannot beat two longer forward overlaps")
  func competingRuns() throws {
    // The first twelve rows recur at the far end, while another repeated
    // row group creates two forward matches. The rest identifies the page.
    func page(_ top: Int) -> LongScreenshotSignature {
      frame(top) { row in
        switch row {
        case 224..<239: row - 224 + 12
        case 239..<251: row - 239
        default: row
        }
      }
    }
    var stitch = LongScreenshotStitch(geometry: try geometry(), first: page(0), scrollValue: nil)
    _ = stitch.add(page(12), at: 0.02)
    #expect(stitch.position == 12)
    #expect(stitch.imageRows == 251)
    #expect(stitch.stripsAbove == nil)
  }

  @Test("A scrollbar drag cannot reconnect through a single copy of a wide label")
  func dragAcrossGap() throws {
    func key(_ row: Int) -> Int { (14..<39).contains(row) ? 0 : row + 1 }
    let initial = frame(0, key: key)
    var stitch = LongScreenshotStitch(geometry: try geometry(), first: initial, scrollValue: nil)
    let before = stitch.layout
    _ = stitch.add(frame(1_500), at: 0.01)
    // The same first 39 rows could make this look like a move up by 200.
    // They contain one heading and a blank margin. There is no input hint.
    let distant = frame(0) { $0 < 200 ? $0 + 6_000 : key($0 - 200) }
    _ = stitch.add(distant, at: 0.02)
    #expect(stitch.layout == before)
    #expect(stitch.lastDecision?.rejection != nil)
    _ = stitch.add(initial, at: 0.03)
    _ = stitch.add(frame(120, key: key), at: 0.04)
    #expect(stitch.position == 120)
    #expect(stitch.imageRows == 359)
  }

  @Test("Only a visible prefix of a multi-event flick can explain an overlap after a large input")
  func ambiguousFlick() throws {
    let layout = try geometry()
    for separate in [true, false] {
      var stitch = LongScreenshotStitch(geometry: layout, first: frame(0), scrollValue: nil)
      if separate {
        stitch.request(.down, points: 93, auto: false, at: 0.01)
        stitch.request(.down, points: 410, auto: false, at: 0.02)
      } else {
        stitch.request(.down, points: 503, auto: false, at: 0.02)
      }
      // The first 146 rows are an exact match. They could also belong
      // to a second copy of the card a whole viewport further down.
      _ = stitch.add(frame(93), at: 0.03)
      #expect(stitch.position == (separate ? 93 : 0))
      #expect(stitch.imageRows == (separate ? 332 : 239))
      #expect((stitch.lastDecision?.rejection == nil) == separate)
    }
  }

  @Test("A historical title cannot replace a whole viewport after a skipped section")
  func conflictingRevisit() throws {
    var stitch = LongScreenshotStitch(geometry: try geometry(), first: frame(0), scrollValue: nil)
    stitch.request(.down, points: 171, auto: false, at: 0.01)
    _ = stitch.add(frame(171), at: 0.02)
    let before = stitch.current.signature.cells
    stitch.request(.down, points: 2_376, auto: false, at: 0.03)
    _ = stitch.add(frame(2_000), at: 0.04)
    let distant = frame(0) { $0 < 68 ? 171 + $0 : 4_000 + $0 }
    _ = stitch.add(distant, at: 0.05)
    #expect(stitch.lastDecision?.rejection != nil)
    #expect(stitch.current.signature.cells == before)
    #expect(stitch.imageRows == 410)
  }

  @Test("A small scroll of a repeating card preserves individually numbered rows")
  func smallMovementWithinRepeatedCard() throws {
    func page(_ top: Int) -> LongScreenshotSignature {
      frame(top) { row in
        let local = row % 216
        return (80...103).contains(local) ? row + 1_000 : local + 1
      }
    }
    var stitch = LongScreenshotStitch(geometry: try geometry(), first: page(0), scrollValue: nil)
    for i in 1...60 {
      let time = Double(i) / 60
      stitch.request(.down, points: 9, auto: false, at: time - 0.001)
      _ = stitch.add(page(9 * i), at: time)
      #expect(stitch.position == 9 * i)
    }
    #expect(stitch.imageRows == 779)
  }

  @Test("A queued frame accounts only for wheel events already visible in its pixels")
  func pendingEvents() {
    var edges = LongScreenshotEdges(scrollValue: nil)
    edges.request(.down, points: 63, auto: false, at: 0.01)
    edges.request(.down, points: 64, auto: false, at: 0.02)
    edges.request(.down, points: 127, auto: false, at: 0.03)
    #expect(edges.recentRequest(at: 0.025)?.pendingPoints == 127)
    edges.moved(126, at: 0.025, scale: 2)
    #expect(edges.recentRequest(at: 0.025)?.pendingPoints == 64)
    #expect(edges.recentRequest(at: 0.04)?.pendingPoints == 191)
    edges.moved(382, at: 0.04, scale: 2)
    #expect(edges.recentRequest(at: 0.05)?.pendingPoints == 0)
  }

  @Test(
    "A skipped viewport cannot prepend a template or extend a disconnected document",
    arguments: [false, true])
  func disconnected(reversalQueuedEarly: Bool) throws {
    var stitch = LongScreenshotStitch(geometry: try geometry(), first: frame(0), scrollValue: nil)
    stitch.request(.down, points: 138, auto: false, at: 0.01)
    _ = stitch.add(frame(138), at: 0.02)
    let prior = stitch.layout
    // An apparent -155 px match would prepend 17 rows. A later apparent
    // +94 px match would instead append a distant copy of the same card.
    stitch.request(.down, points: 277, auto: false, at: 0.03)
    _ = stitch.add(frame(0) { $0 >= 155 ? $0 - 17 : 5_000 + $0 }, at: 0.04)
    #expect(stitch.layout == prior)
    stitch.request(.down, points: 277, auto: false, at: 0.05)
    if reversalQueuedEarly {
      stitch.request(.up, points: 692, auto: false, at: 0.4)
    }
    _ = stitch.add(frame(232), at: 0.06)
    _ = stitch.tick(at: 0.38)
    #expect(stitch.layout == prior)
    #expect(stitch.lost == .down)
    if !reversalQueuedEarly {
      stitch.request(.up, points: 692, auto: false, at: 0.4)
    }
    _ = stitch.add(frame(0), at: 0.41)
    #expect(stitch.lost == nil)
    #expect(stitch.position == 0)
    #expect(stitch.imageRows == prior.height)
  }

  @Test("A repeated title at the far edge cannot reverse a drag across unseen rows")
  func disconnectedTitle() throws {
    let viewport = CGRect(x: 0, y: 0, width: 320, height: 804)
    let geometry = try #require(
      LongScreenshotGeometry.make(
        selection: viewport, scrollArea: nil, displaySize: viewport.size, scale: 1))
    func page(_ top: Int) -> LongScreenshotSignature {
      frame(top, rows: 804) { row in
        let y = row % 1_728
        return y < 38 ? (y < 16 ? 0 : 1) : row + 2_000
      }
    }
    var stitch = LongScreenshotStitch(geometry: geometry, first: page(0), scrollValue: nil)
    // This jump can appear to move back 766 rows if only the heading is matched.
    for (index, top) in [962, 1_924, 2_886, 3_848].enumerated() {
      let time = Double(index + 1) / 30
      let next = page(top)
      _ = stitch.add(next, at: time)
      #expect(stitch.position == 0)
      #expect(stitch.imageRows == 804)
    }
    #expect(stitch.gap?.hasMotion == true)
  }

  @Test("A precise flick across a short band can be located in its own window")
  func corroboratedWindowMotion() throws {
    let column = CGRect(x: 0, y: 0, width: 320, height: 1_152)
    let geometry = try #require(
      LongScreenshotGeometry.make(
        selection: CGRect(x: 0, y: 423, width: 320, height: 239), scrollArea: nil,
        displaySize: column.size, scale: 1, windowColumn: column))
    var stitch = LongScreenshotStitch(
      geometry: geometry, first: frame(423), firstArea: frame(0, rows: 1_152), scrollValue: nil)
    stitch.request(.down, points: 761, auto: false, at: 0.01)
    _ = stitch.add(
      frame(761 + 423), area: frame(761, rows: 1_152), previousAreaPosition: 0, at: 0.02)
    #expect(stitch.position == 761)
    #expect(stitch.imageRows == 1_000)
    #expect(stitch.lastDecision?.source == .area)
  }

  @Test(
    "A blank edge needs independently confirmed motion before continuing through window margins",
    arguments: [false, true])
  func windowMomentum(confirmed: Bool) throws {
    let column = CGRect(x: 0, y: 0, width: 320, height: 1_152)
    let geometry = try #require(
      LongScreenshotGeometry.make(
        selection: CGRect(x: 0, y: 423, width: 320, height: 239), scrollArea: nil,
        displaySize: column.size, scale: 1, windowColumn: column))
    // Only the first 14 rows of the selection lie inside the overlap.
    // Both cards have a blank margin at that location.
    func key(_ y: Int) -> Int {
      (639..<653).contains(y) || (1_354..<1_368).contains(y) ? 0 : y + 1
    }
    func band(_ top: Int) -> LongScreenshotSignature { frame(top + 423, key: key) }
    func area(_ top: Int) -> LongScreenshotSignature { frame(top, rows: 1_152, key: key) }
    let start = confirmed ? 0 : 216
    var stitch = LongScreenshotStitch(
      geometry: geometry, first: band(start), firstArea: area(start), scrollValue: nil)
    if confirmed {
      _ = stitch.add(band(216), area: area(216), previousAreaPosition: 0, at: 0.01)
      #expect(stitch.position == 216)
    }
    _ = stitch.add(
      band(931), area: area(931), previousAreaPosition: stitch.position, at: 0.03)
    #expect(stitch.position == (confirmed ? 931 : 0))
    #expect(stitch.imageRows == (confirmed ? 1_170 : 239))
  }

  @Test("An independently scrolling pane below the selection is never captured")
  func stationarySelection() throws {
    let column = CGRect(x: 0, y: 0, width: 320, height: 720)
    let geometry = try #require(
      LongScreenshotGeometry.make(
        selection: CGRect(x: 0, y: 0, width: 320, height: 239), scrollArea: nil,
        displaySize: column.size, scale: 1, windowColumn: column))
    let band = frame(0)
    var stitch = LongScreenshotStitch(
      geometry: geometry, first: band, firstArea: frame(0, rows: 720), scrollValue: nil)
    stitch.request(.down, points: 140, auto: false, at: 0.01)
    let changedOutside = frame(0, rows: 720) { $0 < 239 ? $0 : $0 + 140 }
    _ = stitch.add(band, area: changedOutside, previousAreaPosition: 0, at: 0.02)
    _ = stitch.idle(at: 0.6)
    #expect(stitch.position == 0)
    #expect(stitch.imageRows == 239)
    #expect(!stitch.offersTail)
  }
}
