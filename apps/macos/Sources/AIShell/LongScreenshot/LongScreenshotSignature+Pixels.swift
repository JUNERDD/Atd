import AICore
import Accelerate
import Foundation
import Synchronization
import zlib

extension LongScreenshotProfile {
  /// Project only the columns that will be stitched, including the rows available
  /// for bridging. Horizontal resampling leaves each native row independently addressable.
  nonisolated static func make(
    luminance base: UnsafeRawPointer, bytesPerRow: Int, geometry: LongScreenshotGeometry
  ) -> LongScreenshotProfile? {
    let rows = geometry.areaRows
    let columns = geometry.matchedStreamColumns
    let width = LongScreenshotSignature.segmentCount(columns: columns.count) * 2
    var source = vImage_Buffer(
      data: UnsafeMutableRawPointer(
        mutating: base.advanced(by: rows.lowerBound * bytesPerRow + columns.lowerBound)),
      height: vImagePixelCount(rows.count), width: vImagePixelCount(columns.count),
      rowBytes: bytesPerRow)
    var samples = [UInt8](repeating: 0, count: rows.count * width)
    let status = samples.withUnsafeMutableBytes { bytes in
      var scaled = vImage_Buffer(
        data: bytes.baseAddress, height: source.height, width: vImagePixelCount(width),
        rowBytes: width)
      return vImageScale_Planar8(&source, &scaled, nil, vImage_Flags(kvImageNoFlags))
    }
    guard status == kvImageNoError else { return nil }
    let top = -geometry.headRows.count
    return LongScreenshotProfile(rows: top..<(top + rows.count), width: width, samples: samples)
  }
}

extension LongScreenshotSignature {
  /// Hash color rows while a second worker builds one luminance plane for both
  /// the column scan and the seam profile. Join before releasing the pixel buffer.
  nonisolated static func measure(
    pixels base: UnsafeRawPointer, bytesPerRow: Int, geometry: LongScreenshotGeometry,
    scratch: LongScreenshotScratch
  ) -> (LongScreenshotSignature, LongScreenshotSignature?)? {
    let source = Source(base: base, bytesPerRow: bytesPerRow)
    let result = Mutex(Measurement())
    DispatchQueue.concurrentPerform(iterations: 2) { pass in
      if pass == 0 {
        let rows = source.rowHashes(geometry)
        result.withLock { $0.rows = rows }
        return
      }
      guard
        let plane = scratch.luminance(
          source.base, bytesPerRow: source.bytesPerRow, geometry: geometry)
      else { return }
      let luma = Source(base: plane, bytesPerRow: geometry.streamWidth)
      DispatchQueue.concurrentPerform(iterations: 2) { channel in
        if channel == 0 {
          let hashes = luma.columnHashes(geometry, scratch: scratch)
          result.withLock { $0.columns = hashes }
        } else {
          let profile = LongScreenshotProfile.make(
            luminance: luma.base, bytesPerRow: luma.bytesPerRow, geometry: geometry)
          result.withLock { $0.profile = profile }
        }
      }
    }
    return result.withLock { $0.signatures(geometry) }
  }

  private nonisolated struct Measurement: Sendable {
    var rows: Pair?
    var columns: Pair?
    var profile: LongScreenshotProfile?

    func signatures(_ geometry: LongScreenshotGeometry)
      -> (LongScreenshotSignature, LongScreenshotSignature?)?
    {
      guard let rows, let columns else { return nil }
      var band = rows.band.signature(rows: geometry.bandRows.count, columns: columns.band)
      band.profile = profile
      let area =
        geometry.measuresArea
        ? rows.area.signature(rows: geometry.areaRows.count, columns: columns.area) : nil
      return (band, area)
    }
  }

  private nonisolated struct Pair: Sendable {
    let band: Hashes
    let area: Hashes
  }

  private nonisolated struct Hashes: Sendable {
    var values: [UInt64]
    var informative: [Bool]

    init(count: Int) {
      values = .init(repeating: 0, count: count)
      informative = .init(repeating: false, count: count)
    }

    init(_ all: Self, range: Range<Int>) {
      if range == all.values.indices {
        self = all
        return
      }
      values = Array(all.values[range])
      informative = Array(all.informative[range])
    }

    func signature(rows: Int, columns: Self) -> LongScreenshotSignature {
      LongScreenshotSignature(
        rows: rows, segments: values.count / rows, cells: values,
        informative: informative, columns: columns.values, columnsInformative: columns.informative)
    }
  }

  /// The stream holds a read lock (or owns a frozen bitmap) until the synchronous
  /// parallel loop joins. The pointer is never written through or returned.
  private nonisolated struct Source: @unchecked Sendable {
    let base: UnsafeRawPointer
    let bytesPerRow: Int

    func rowHashes(_ geometry: LongScreenshotGeometry) -> Pair {
      let width = geometry.measuredColumns
      let all = cells(rows: geometry.areaRows, columns: width)
      let selected = geometry.matchedStreamColumns
      if width == selected {
        let segments = LongScreenshotSignature.segmentCount(columns: width.count)
        let start = geometry.headRows.count * segments
        let end = start + geometry.bandRows.count * segments
        return Pair(band: Hashes(all, range: start..<end), area: all)
      }
      return Pair(band: cells(rows: geometry.bandRows, columns: selected), area: all)
    }

    private func cells(rows: Range<Int>, columns: Range<Int>) -> Hashes {
      let width = columns.count
      let segments = LongScreenshotSignature.segmentCount(columns: width)
      let spans = (0..<segments).map { index in
        let span = LongScreenshotSignature.segmentColumns(index, of: segments, columns: width)
        return (
          offset: (columns.lowerBound + span.lowerBound) * 4, bytes: uInt(span.count * 4),
          pixels: span.count
        )
      }
      var result = Hashes(count: rows.count * segments)
      result.values.withUnsafeMutableBufferPointer { hashes in
        result.informative.withUnsafeMutableBufferPointer { info in
          var row = rows.lowerBound
          var cell = 0
          while row < rows.upperBound {
            let start = base.advanced(by: row * bytesPerRow)
            var segment = 0
            while segment < segments {
              let span = spans[segment]
              let source = start.advanced(by: span.offset)
              let flat = Self.isUniform(source, pixels: span.pixels)
              hashes[cell] =
                flat
                ? UInt64(source.loadUnaligned(as: UInt32.self))
                : Self.hash(source, bytes: span.bytes)
              info[cell] = !flat
              cell += 1
              segment += 1
            }
            row += 1
          }
        }
      }
      return result
    }

    func columnHashes(_ geometry: LongScreenshotGeometry, scratch: LongScreenshotScratch) -> Pair? {
      let area = geometry.areaRows
      let columns = geometry.measuredColumns
      guard
        let turned = scratch.rotated(base, bytesPerRow: bytesPerRow, rows: area, columns: columns)
      else { return nil }
      let selected = geometry.matchedStreamColumns
      let start = selected.lowerBound - columns.lowerBound
      let end = start + selected.count
      // One clockwise turn covers both regions. Each run starts at the
      // bottom of the area, so the band starts after the tail, not the head.
      func runs(_ range: Range<Int>, rows: Range<Int>) -> Hashes {
        var result = Hashes(count: range.count)
        let length = uInt(rows.count)
        for column in range {
          let index = column - range.lowerBound
          let offset = column * area.count + (area.upperBound - rows.upperBound)
          let run = UnsafeRawPointer(turned.advanced(by: offset))
          result.values[index] = Self.hash(run, bytes: length)
          result.informative[index] =
            rows.count > 1 && memcmp(run, run.advanced(by: 1), rows.count - 1) != 0
        }
        return result
      }
      let all = runs(0..<columns.count, rows: area)
      let band =
        area == geometry.bandRows
        ? Hashes(all, range: start..<end)
        : runs(start..<end, rows: geometry.bandRows)
      return Pair(band: band, area: all)
    }

    /// Keep the top bit for hashed cells. A uniform cell stores its
    /// exact BGRA value directly, avoiding two passes over blank margins.
    private nonisolated static func hash(_ bytes: UnsafeRawPointer, bytes count: uInt) -> UInt64 {
      let data = bytes.assumingMemoryBound(to: Bytef.self)
      let crc = crc32(0, data, count)
      let adler = adler32(1, data, count)
      return (1 << 63) | UInt64(crc) << 32 | UInt64(adler & 0xFFFF_FFFF)
    }

    /// Whether `pixels` 32-bit pixels are all one: each equals the next.
    private nonisolated static func isUniform(_ start: UnsafeRawPointer, pixels: Int) -> Bool {
      pixels < 2 || memcmp(start, start.advanced(by: 4), (pixels - 1) * 4) == 0
    }
  }
}

/// The stream serializes frames. Make a luminance plane for stationary
/// columns and seam profiles, while keeping full BGRA for the row matches.
nonisolated final class LongScreenshotScratch: @unchecked Sendable {
  private var memory: UnsafeMutableRawPointer?
  private var capacity = 0
  deinit { memory?.deallocate() }

  func luminance(
    _ base: UnsafeRawPointer, bytesPerRow: Int, geometry: LongScreenshotGeometry
  ) -> UnsafeMutableRawPointer? {
    let pixels = geometry.height * geometry.streamWidth
    if pixels > capacity {
      memory?.deallocate()
      memory = UnsafeMutableRawPointer.allocate(byteCount: 2 * pixels, alignment: 16)
      capacity = pixels
    }
    guard let memory else { return nil }
    var input = vImage_Buffer(
      data: UnsafeMutableRawPointer(mutating: base),
      height: vImagePixelCount(geometry.height), width: vImagePixelCount(geometry.streamWidth),
      rowBytes: bytesPerRow)
    var output = vImage_Buffer(
      data: memory, height: input.height, width: input.width, rowBytes: geometry.streamWidth)
    let result = vImageMatrixMultiply_ARGB8888ToPlanar8(
      &input, &output, [29, 150, 77, 0], 256, nil, 0, vImage_Flags(kvImageNoFlags))
    return result == kvImageNoError ? memory : nil
  }

  func rotated(
    _ base: UnsafeRawPointer, bytesPerRow: Int, rows: Range<Int>, columns: Range<Int>
  ) -> UnsafeMutableRawPointer? {
    guard let memory, rows.count * columns.count <= capacity else { return nil }
    var source = vImage_Buffer(
      data: UnsafeMutableRawPointer(
        mutating: base.advanced(by: rows.lowerBound * bytesPerRow + columns.lowerBound)),
      height: vImagePixelCount(rows.count), width: vImagePixelCount(columns.count),
      rowBytes: bytesPerRow)
    let buffer = memory.advanced(by: capacity)
    var target = vImage_Buffer(
      data: buffer, height: vImagePixelCount(columns.count),
      width: vImagePixelCount(rows.count), rowBytes: rows.count)
    let error = vImageRotate90_Planar8(
      &source, &target, UInt8(kRotate90DegreesClockwise), 0, vImage_Flags(kvImageNoFlags))
    return error == kvImageNoError ? buffer : nil
  }
}
