import Accelerate
import Foundation

/// A small horizontal projection at native row resolution. Coordinates are relative to
/// the band for a frame and absolute document rows for a committed edge.
public struct LongScreenshotProfile: Sendable {
  let rows: Range<Int>
  private static let lumaTolerance = 2
  let width: Int
  let samples: [UInt8]

  public init(rows: Range<Int>, width: Int, samples: [UInt8]) {
    precondition(width > 0 && samples.count == rows.count * width)
    self.rows = rows
    self.width = width
    self.samples = samples
  }

  func columns(excluding parts: LongScreenshotMatcher.Static, pixels: Int) -> Range<Int> {
    let left = parts.left * width / max(pixels, 1)
    let right = parts.right * width / max(pixels, 1)
    return left..<(max(left, width - right))
  }

  enum Agreement {
    case verified, insufficient, conflict
  }

  /// Check independent vertical blocks along the proposed overlap. A blank background
  /// contributes no votes. A text block present on only one side counts *against* the seam.
  func compare(
    to other: Self, offset: Int, region: Range<Int>, columns: some Collection<Int>,
    heldOutOnly: Bool = false
  ) -> Agreement {
    guard width == other.width else { return .insufficient }
    let available = (other.rows.lowerBound - offset)..<(other.rows.upperBound - offset)
    let overlap = rows.clamped(to: region).clamped(to: available)
    guard overlap.count >= LongScreenshotMatcher.minimumOverlap else { return .insufficient }
    var votes = 0
    var conflicts = 0
    var heights = 0
    // A repaint elsewhere must not erase an uninterrupted run of matching
    // blocks across the full active width. Blank blocks carry no evidence.
    var uninterrupted = 0
    var shared = 0
    for start in stride(from: overlap.lowerBound, to: overlap.upperBound, by: 24) {
      let n = min(24, overlap.upperBound - start)
      if n < 8 { break }
      let previousConflicts = conflicts
      var supported = false
      for col in columns where !heldOutOnly || !col.isMultiple(of: 2) {
        var i = (start - rows.lowerBound) * width + col
        var j = (start + offset - other.rows.lowerBound) * width + col
        var sumX = 0
        var sumY = 0
        var energy = 0
        var error = 0
        let end = i + n * width
        while i < end {
          let x = Int(samples[i])
          let y = Int(other.samples[j])
          sumX += x
          sumY += y
          energy += x * x + y * y
          error += (x - y) * (x - y)
          i += width
          j += width
        }
        let variation = energy * n - sumX * sumX - sumY * sumY
        // Ignore flat or almost flat columns (combined RMS below three luma levels).
        guard variation >= 9 * n * n else { continue }
        if error <= 4 * n || (error <= 64 * n && error * n * 6 <= variation) {
          votes += 1
          supported = true
        } else {
          conflicts += 1
        }
      }
      if supported { heights += 1 }
      if conflicts != previousConflicts {
        uninterrupted = 0
      } else if supported {
        uninterrupted += 1
        shared = max(shared, uninterrupted)
      }
    }
    if shared >= 2 && votes >= 3 { return .verified }
    if conflicts >= 2 && conflicts * 2 > votes { return .conflict }
    return heights >= 2 && votes >= 3 && votes >= conflicts * 3 ? .verified : .insufficient
  }

  /// Bounded secondary search for a slightly repainted band. Each disjoint height
  /// nominates one textured column. Odd columns are reserved for independent validation.
  func translation(
    from reference: Self, region: Range<Int>, columns: Range<Int>
  ) -> Int? {
    let length = 32
    let band = region.clamped(to: rows).clamped(to: reference.rows)
    guard width == reference.width, band.count >= length * 2 else { return nil }
    let slices = min(8, band.count / length)
    var votes: [Int: Int] = [:]
    for k in 0..<slices {
      let lower = band.lowerBound + k * band.count / slices
      let upper = band.lowerBound + (k + 1) * band.count / slices
      let window = lower..<upper
      guard let anchor = anchor(in: window, columns: columns, reference: reference, length: length),
        let offset = peak(
          at: anchor.row, column: anchor.column, length: length, reference: reference, band: band,
          columns: columns)
      else { continue }
      votes[offset, default: 0] += 1
    }
    guard let best = votes.max(by: { $0.value < $1.value }),
      best.value >= 2, best.value * 2 > votes.values.reduce(0, +),
      best.key == 0 || agrees(with: reference, offset: best.key, band: band, columns: columns),
      compare(to: reference, offset: best.key, region: band, columns: columns, heldOutOnly: true)
        == .verified
    else { return nil }
    return best.key
  }

  /// A soft peak has to explain what changed across the entire row. Compare
  /// it at the same luminance precision used to disambiguate repeated peaks.
  private func agrees(
    with reference: Self, offset: Int, band: Range<Int>, columns: Range<Int>
  ) -> Bool {
    let overlap = band.clamped(to: (band.lowerBound - offset)..<(band.upperBound - offset))
    var agreed = 0
    var disputed = 0
    for row in overlap {
      let current = (row - rows.lowerBound) * width
      let original = (row - reference.rows.lowerBound) * width
      let shifted = original + offset * width
      var changed = false
      var confirmed = true
      for col in columns {
        let value = Int(samples[current + col])
        if abs(value - Int(reference.samples[original + col])) <= Self.lumaTolerance { continue }
        changed = true
        if abs(value - Int(reference.samples[shifted + col])) > Self.lumaTolerance {
          confirmed = false
          break
        }
      }
      guard changed else { continue }
      if confirmed { agreed += 1 } else { disputed += 1 }
    }
    return agreed >= LongScreenshotMatcher.minimumEvidenceRows
      && Double(agreed) >= Double(agreed + disputed) * LongScreenshotMatcher.minimumScore
  }

  private func anchor(
    in span: Range<Int>, columns: Range<Int>, reference: Self, length: Int
  ) -> (row: Int, column: Int)? {
    var best: (Int, Int)?
    var strength = 0
    for col in columns where col.isMultiple(of: 2) {
      for start in stride(from: span.lowerBound, through: span.upperBound - length, by: length) {
        var energy = 0
        var change = 0
        var i = (start - rows.lowerBound) * width + col
        var j = (start - reference.rows.lowerBound) * width + col
        for _ in 1..<length {
          let delta = Int(samples[i + width]) - Int(samples[i])
          let difference = Int(samples[i]) - Int(reference.samples[j])
          energy += delta * delta
          change += difference * difference
          i += width
          j += width
        }
        let score = min(energy, change)
        if score > max(strength, length * 9) {
          strength = score
          best = (start, col)
        }
      }
    }
    return best
  }

  /// The kernel is zero mean, so the dot product already removes the local mean
  /// of the reference. Normalize with a sliding energy, including the zero-shift
  /// competitor. Reject repeated peaks rather than picking the nearest repeat.
  private func peak(
    at start: Int, column: Int, length: Int, reference: Self, band: Range<Int>, columns: Range<Int>
  ) -> Int? {
    var kernel = (start..<(start + length)).map {
      Float(samples[($0 - rows.lowerBound) * width + column])
    }
    let mean = kernel.reduce(0, +) / Float(length)
    var power: Float = 0
    for i in kernel.indices {
      kernel[i] -= mean
      power += kernel[i] * kernel[i]
    }
    guard power > Float(length * 9) else { return nil }
    let input = band.map {
      Float(reference.samples[($0 - reference.rows.lowerBound) * width + column])
    }
    let count = input.count - length + 1
    var dots = [Float](repeating: 0, count: count)
    vDSP_conv(input, 1, kernel, 1, &dots, 1, vDSP_Length(count), vDSP_Length(length))
    var sum: Float = 0
    var energy: Float = 0
    for x in input.prefix(length) {
      sum += x
      energy += x * x
    }
    var best: Float = 0
    var index = 0
    for i in dots.indices {
      if i > 0 {
        let x = input[i - 1]
        let y = input[i + length - 1]
        sum += y - x
        energy += y * y - x * x
      }
      let variance = energy - sum * sum / Float(length)
      dots[i] = variance > Float(length * 9) ? dots[i] / sqrt(power * variance) : 0
      if dots[i] > best {
        best = dots[i]
        index = i
      }
    }
    guard best >= 0.94 else { return nil }
    let competing = dots.indices.filter { abs($0 - index) > 2 && dots[$0] >= best - 0.04 }
    if competing.isEmpty { return band.lowerBound + index - start }
    // A repeated icon may have many identical peaks. Retain a vote only
    // if its other search columns identify a single instance of it.
    var winner: Int?
    for candidate in [index] + competing {
      let offset = band.lowerBound + candidate - start
      let comparable = band.clamped(to: (band.lowerBound - offset)..<(band.upperBound - offset))
      let context = (start - length..<(start + 2 * length)).clamped(to: comparable)
      let aligned = context.allSatisfy { row in
        let lhs = (row - rows.lowerBound) * width
        let rhs = (row + offset - reference.rows.lowerBound) * width
        return columns.allSatisfy { col in
          !col.isMultiple(of: 2)
            || abs(Int(samples[lhs + col]) - Int(reference.samples[rhs + col]))
              <= Self.lumaTolerance
        }
      }
      guard aligned else { continue }
      guard winner == nil else { return nil }
      winner = offset
    }
    return winner
  }
}
