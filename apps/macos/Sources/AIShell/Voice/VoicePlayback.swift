import AVFAudio
import Foundation

/// Compressed output stays in memory. PCM uses the call's own engine and completion is reported
/// only after the last scheduled buffer has reached the device.
final class VoicePlayback {
  let driver: VoiceAudioDriver
  private var player: AVAudioPlayer?
  private var delegate: PlaybackDelegate?
  private var node: AVAudioPlayerNode?
  private var format: AVAudioFormat?
  private var active = UUID()
  private var pending = 0
  private var encoded = Data()
  private var done = false
  private var monitor: Task<Void, Never>?
  private var played = 0
  var ended: () -> Void = {}
  var failed: () -> Void = {}
  var level: (Double) -> Void = { _ in }

  init(driver: VoiceAudioDriver) { self.driver = driver }
  convenience init(engine: AVAudioEngine) { self.init(driver: VoiceAudioDriver(engine: engine)) }

  var interrupted: Bool { pending > 0 && (!driver.isRunning || node?.isPlaying != true) }

  func begin(rate: Int, pcm: Bool) throws {
    _ = stop()
    done = false
    played = 0
    if pcm {
      let node = AVAudioPlayerNode()
      guard let format = AVAudioFormat(standardFormatWithSampleRate: Double(rate), channels: 1)
      else { throw CancellationError() }
      self.node = node
      self.format = format
      try driver.withPlaybackEngine { engine in
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
        if !engine.isRunning { try engine.start() }
      }
    }
  }

  func append(_ data: Data) throws {
    guard let node, let format else {
      encoded.append(data)
      return
    }
    let count = data.count / 2
    guard count > 0,
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
      let channel = buffer.floatChannelData?.pointee
    else { throw CancellationError() }
    buffer.frameLength = AVAudioFrameCount(count)
    var peak: Float = 0
    data.withUnsafeBytes { bytes in
      for i in 0..<count {
        let value = Float(bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) / 32768
        peak = max(peak, abs(value))
        channel[i] = value
      }
    }
    level(Double(peak))
    let id = active
    pending += 1
    node.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] type in
      let reachedDevice = type == .dataPlayedBack
      Task { @MainActor in
        guard let self, self.active == id else { return }
        guard reachedDevice, !self.interrupted else { return self.failed() }
        self.played += count
        self.pending -= 1
        if self.done && self.pending == 0 { self.ended() }
      }
    }
    if !node.isPlaying { node.play() }
  }

  func finish() throws {
    done = true
    if !encoded.isEmpty {
      let player = try AVAudioPlayer(data: encoded)
      let id = active
      let delegate = PlaybackDelegate { [weak self] success in
        guard let self, active == id else { return }
        monitor?.cancel()
        if success { ended() } else { failed() }
      }
      self.delegate = delegate
      player.delegate = delegate
      guard player.play() else { throw CancellationError() }
      self.player = player
      // An interruption can stop playback without the finish callback. Polling
      // can report that failure, never a successful delivery.
      monitor = Task { [weak self] in
        while player.isPlaying, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
        try? await Task.sleep(for: .milliseconds(300))
        if !Task.isCancelled, self?.active == id { self?.failed() }
      }
    } else if pending == 0 {
      ended()
    }
  }

  @discardableResult func stop() -> Int {
    active = UUID()
    monitor?.cancel()
    player?.delegate = nil
    delegate = nil
    player?.stop()
    player = nil
    if let node {
      if let render = node.lastRenderTime, let clock = node.playerTime(forNodeTime: render) {
        played = max(played, Int(clock.sampleTime))
      }
      node.stop()
      driver.withPlaybackEngine { engine in
        engine.detach(node)
      }
      self.node = nil
    }
    format = nil
    pending = 0
    encoded.removeAll()
    defer { played = 0 }
    return played
  }
}

/// Each encoded clip owns one delegate. Its callback cannot complete a replacement clip.
private nonisolated final class PlaybackDelegate: NSObject, AVAudioPlayerDelegate {
  private let result: @MainActor @Sendable (Bool) -> Void

  init(_ result: @escaping @MainActor @Sendable (Bool) -> Void) { self.result = result }

  func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor [result] in result(flag) }
  }

  func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: (any Error)?) {
    Task { @MainActor [result] in result(false) }
  }
}
