import AICore
import SwiftUI

/// The prototype's fixed dot grid. Only microphone input moves the line vertically.
/// Other call states travel along the middle row so playback cannot look like capture.
struct VoiceDots: View {
  let voice: VoiceIsland
  let reduce: Bool
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.accessibilityReduceTransparency) private var opaque
  @State private var since = Date.now

  private var indicator: Indicator {
    if voice.approval { return .approval }
    if voice.muted { return .muted }
    switch voice.phase {
    case .paused: return .muted
    case .ready: return .ready
    case .preparing: return .connecting
    case .waiting, .finalizing: return .working
    case .speaking: return .answer
    case .listening: return .microphone
    }
  }

  var body: some View {
    let mode = indicator
    let tint: Color = contrast == .increased || opaque ? .primary : mode.tint
    let strength = mode == .microphone ? min(1, max(0, voice.level)) : 0
    TimelineView(.animation(minimumInterval: 1 / 30, paused: reduce || mode == .muted)) { tick in
      Grid(
        mode: mode, tint: tint, time: reduce ? 0.72 : tick.date.timeIntervalSinceReferenceDate,
        elapsed: reduce ? 0.32 : max(0, tick.date.timeIntervalSince(since)), level: strength
      )
      .animation(reduce ? nil : .easeOut(duration: 0.09), value: strength)
    }
    .onChange(of: mode) { since = .now }
    .frame(maxWidth: .infinity, maxHeight: 26)
    .mask(
      LinearGradient(
        colors: [.clear, .black, .black, .black, .clear], startPoint: .leading, endPoint: .trailing)
    )
    .accessibilityHidden(true)
  }

  private enum Indicator {
    case microphone, answer, connecting, working, muted, approval, ready

    var tint: Color {
      switch self {
      case .microphone, .connecting, .ready: .blue.mix(with: .primary, by: 0.42)
      case .working, .approval: .orange
      case .answer: .green
      case .muted: .secondary
      }
    }

    func brightness(at x: Double, column: Int, elapsed: Double, time: Double) -> Double {
      let radius = abs(2 * x - 1)
      let tau = 2 * Double.pi
      func bell(_ d: Double) -> Double { exp(-d * d) }
      switch self {
      case .microphone: return 0.84 + 0.19 * cos(1.73 * x * tau - time * 3.9)
      case .muted: return column.isMultiple(of: 2) ? 0.82 : 0.035
      case .connecting:
        return 0.18 + 0.89 * bell((radius - (1 - elapsed / 0.72)) / 0.2)
      case .ready:
        return 0.3 + (0.4 + 0.24 * cos(tau * elapsed / 3.2)) * bell(radius / 0.58)
      case .working:
        let trail = (elapsed / 1.24 + 1.23 - x).truncatingRemainder(dividingBy: 1)
        return 0.26 + 0.88 * (bell(trail / 0.22) + bell((1 - trail) / 0.055))
      case .answer:
        let pulse = 0.5 + 0.5 * cos(tau * (radius - elapsed / 1.12 - 0.22))
        return 0.24 + 0.84 * pulse * pulse * pulse
      case .approval:
        let t = elapsed.truncatingRemainder(dividingBy: 3.2)
        let flash = bell((t - 0.24) / 0.15) + bell((t - 0.68) / 0.15)
        return 0.22 + (0.42 + 0.55 * flash) * bell((radius - 0.32) / 0.12)
      }
    }
  }

  private struct Grid: View, Animatable {
    let mode: Indicator
    let tint: Color
    let time: Double
    let elapsed: Double
    var level: Double

    var animatableData: Double {
      get { level }
      set { level = newValue }
    }

    var body: some View {
      Canvas { context, size in
        let pitch = 3.65
        let count = max(1, Int(size.width / pitch))
        let edge = (size.width - Double(count - 1) * pitch) / 2
        let drive = level * (0.76 + 0.15 * sin(4.1 * time) + 0.09 * cos(6.4 * time))
        for i in 0..<count {
          let p = (Double(i) + 0.5) / Double(count)
          let light = mode.brightness(at: p, column: i, elapsed: elapsed, time: time)
          let x = edge + Double(i) * pitch
          let offset = drive == 0 ? 0 : drive * wave(at: p)
          for row in -3...3 {
            let y = size.height / 2 + Double(row) * pitch
            let d = Double(row) - offset
            let intensity = exp(-1.5 * d * d)
            let glow = exp(-0.39 * d * d)
            let alpha = 0.07 - 0.015 * abs(Double(row)) + light * (0.93 * intensity + 0.25 * glow)
            let r = 1.01 + 0.38 * intensity
            let rect = CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)
            context.fill(Path(ellipseIn: rect), with: .color(tint.opacity(min(1, alpha))))
          }
        }
      }
    }

    private func wave(at p: Double) -> Double {
      let t = p * 2 * .pi
      let main = 1.33 * sin(t * 1.73 - time * 3.9) + 0.82 * sin(t * 3.24 - time * 6.25)
      let overtones = 0.52 * cos(t * 5.2 + time * 4.4) + 0.18 * sin(t * 8.7 - time * 4)
      return min(1, sin(p * .pi) * 2.95) * (main + overtones)
    }
  }
}
