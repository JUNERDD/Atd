import AICore
import AVFoundation
import CoreAudio
import Foundation
import Speech
import os

/// Copy the tap's first channel into a bounded queue. The tap cannot wait on recognition,
/// network sends or main-actor work. Discontinuities abort the turn instead of losing words.
nonisolated struct VoiceSamples: Sendable {
  let values: [Float]

  static func tap(_ continuation: AsyncThrowingStream<Self, any Error>.Continuation)
    -> AVAudioNodeTapBlock
  {
    { buffer, _ in
      guard let source = buffer.floatChannelData?.pointee, buffer.frameLength > 0 else { return }
      let frame = VoiceSamples(
        values: Array(UnsafeBufferPointer(start: source, count: Int(buffer.frameLength))))
      if case .dropped = continuation.yield(frame) {
        continuation.finish(throwing: CancellationError())
      }
    }
  }
}

/// Serializes all `AVAudioEngine`, CoreAudio HAL, and TCC queries on a dedicated background
/// queue so none of them (200–400 ms `AVAudioEngine` startup, ~17 ms TCC XPC, ~11 ms HAL IPC)
/// ever block `@MainActor` or stall WKWebView/Metal frame pacing.
nonisolated final class VoiceAudioDriver: @unchecked Sendable {
  struct AuthorizationSnapshot: Sendable {
    let micAuthorized: Bool
    let speechAuthorized: Bool
  }

  struct CapturePlan: @unchecked Sendable {
    let source: AVAudioFormat
    let destination: AVAudioFormat
    let converter: AVAudioConverter
  }

  private struct State: Sendable {
    var generation: UInt64 = 0
    var running = false
    var tapInstalled = false
    var deviceID: AudioDeviceID?
    var defaultInput: AudioDeviceID?
    var lastInterruption: VoiceStringKey?
  }

  let queue = DispatchQueue(label: "ai.atd.voice.audio", qos: .userInitiated)
  private let engine: AVAudioEngine
  private let state = OSAllocatedUnfairLock(initialState: State())
  // Accessed exclusively on `queue` (and in `deinit` after all references are gone).
  private var defaultListener: AudioObjectPropertyListenerBlock?
  private var configObserver: NSObjectProtocol?

  init(engine: AVAudioEngine = AVAudioEngine()) {
    self.engine = engine
  }

  deinit {
    removeListeners()
  }

  var isRunning: Bool { state.withLock { $0.running } }
  var boundDevice: AudioDeviceID? { state.withLock { $0.deviceID } }

  /// Instant, lock-only interruption check for synchronous paths (never issues XPC/CoreAudio IPC).
  func cachedInterruption(requireRunning: Bool) -> VoiceStringKey? {
    state.withLock { s in
      guard let bound = s.deviceID else { return nil }
      if let recorded = s.lastInterruption { return recorded }
      guard let current = s.defaultInput, current != 0 else { return .noInput }
      if current != bound { return .device }
      if requireRunning && !s.running { return .inputFailed }
      return nil
    }
  }

  static func authorizationStatus(needsSpeech: Bool) async -> AuthorizationSnapshot {
    await withCheckedContinuation { cont in
      DispatchQueue.global(qos: .userInitiated).async {
        let mic = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        let speech = !needsSpeech || SFSpeechRecognizer.authorizationStatus() == .authorized
        cont.resume(returning: AuthorizationSnapshot(micAuthorized: mic, speechAuthorized: speech))
      }
    }
  }

  func bindDevice(onConfigChange: @escaping @MainActor @Sendable () -> Void) async -> AudioDeviceID?
  {
    await runOnQueue { [self] in
      guard let device = VoiceActivity.input, device != 0 else { return nil }
      let alreadyBound = state.withLock { s -> Bool in
        if s.deviceID != nil { return true }
        s.deviceID = device
        s.defaultInput = device
        s.lastInterruption = nil
        return false
      }
      if alreadyBound { return nil }
      installListeners(onConfigChange: onConfigChange)
      return device
    }
  }

  func refreshInterruption(needsSpeech: Bool, requireRunning: Bool) async -> VoiceStringKey? {
    await runOnQueue { [self] in
      guard let bound = state.withLock({ $0.deviceID }) else { return nil }
      let issue: VoiceStringKey?
      if AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
        issue = .permission
      } else if needsSpeech && SFSpeechRecognizer.authorizationStatus() != .authorized {
        issue = .speech
      } else if let current = VoiceActivity.input, current != 0 {
        state.withLock { $0.defaultInput = current }
        if current != bound {
          issue = .device
        } else {
          let running = engine.isRunning
          state.withLock { $0.running = running }
          issue = (requireRunning && !running) ? .inputFailed : nil
        }
      } else {
        state.withLock { $0.defaultInput = nil }
        issue = .noInput
      }
      state.withLock { $0.lastInterruption = issue }
      return issue
    }
  }

  func prepareDuplex() async throws {
    try await runThrowingOnQueue { [self] in
      let bound = state.withLock { $0.deviceID }
      guard bound != nil, cachedInterruption(requireRunning: false) == nil else {
        throw CancellationError()
      }
      let node = engine.inputNode
      if !node.isVoiceProcessingEnabled {
        try node.setVoiceProcessingEnabled(true)
        guard node.isVoiceProcessingEnabled else { throw CancellationError() }
      }
      node.isVoiceProcessingInputMuted = true
    }
  }

  func inputSampleRate() async throws -> Double {
    try await runThrowingOnQueue { [self] in
      let rate = engine.inputNode.outputFormat(forBus: 0).sampleRate
      guard rate > 0, rate.isFinite else { throw CancellationError() }
      return rate
    }
  }

  func startCapture(
    rate: Int,
    call: Bool,
    speechMode: Bool,
    analyzerFormat: AVAudioFormat?,
    continuation: AsyncThrowingStream<VoiceSamples, any Error>.Continuation
  ) async throws -> CapturePlan {
    let gen = state.withLock { s -> UInt64 in
      s.generation &+= 1
      return s.generation
    }
    return try await runThrowingOnQueue { [self] in
      func checkActive() throws {
        let valid = state.withLock { $0.generation == gen && $0.deviceID != nil }
        if !valid { throw CancellationError() }
      }
      try checkActive()
      guard let device = state.withLock({ $0.deviceID }),
        cachedInterruption(requireRunning: false) == nil
      else { throw CancellationError() }

      let node = engine.inputNode
      if call {
        if !node.isVoiceProcessingEnabled {
          try node.setVoiceProcessingEnabled(true)
          guard node.isVoiceProcessingEnabled else { throw CancellationError() }
        }
        node.isVoiceProcessingInputMuted = false
      }
      let format = node.outputFormat(forBus: 0)
      try checkActive()
      let currentDevice = VoiceActivity.input
      state.withLock { $0.defaultInput = currentDevice }
      guard format.channelCount > 0, format.commonFormat == .pcmFormatFloat32,
        !format.isInterleaved, format.sampleRate > 0,
        !speechMode || format.sampleRate == Double(rate),
        device == currentDevice,
        let source = AVAudioFormat(standardFormatWithSampleRate: format.sampleRate, channels: 1),
        let destination = analyzerFormat
          ?? AVAudioFormat(
            commonFormat: .pcmFormatInt16, sampleRate: Double(rate), channels: 1,
            interleaved: false),
        let converter = AVAudioConverter(from: source, to: destination)
      else { throw CancellationError() }

      try checkActive()
      node.installTap(
        onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 20), format: nil,
        block: VoiceSamples.tap(continuation))
      state.withLock { $0.tapInstalled = true }
      do {
        if !engine.isRunning {
          engine.prepare()
          try checkActive()
          try engine.start()
        }
        try checkActive()
        state.withLock { $0.running = engine.isRunning }
      } catch {
        if state.withLock({ $0.tapInstalled }) {
          node.removeTap(onBus: 0)
          state.withLock { $0.tapInstalled = false }
        }
        if !call {
          engine.stop()
          state.withLock { $0.running = false }
        } else {
          if node.isVoiceProcessingEnabled { node.isVoiceProcessingInputMuted = true }
          state.withLock { $0.running = engine.isRunning }
        }
        throw error
      }
      return CapturePlan(source: source, destination: destination, converter: converter)
    }
  }

  /// Immediately invalidates any in-flight `startCapture` and tears down tap/engine on `queue`.
  func detachTap(keepingOutput: Bool, onDetached: (@Sendable () -> Void)? = nil) {
    state.withLock { $0.generation &+= 1 }
    queue.async { [self] in
      let node = engine.inputNode
      let hadTap = state.withLock { s -> Bool in
        let was = s.tapInstalled
        s.tapInstalled = false
        return was
      }
      if hadTap { node.removeTap(onBus: 0) }
      if node.isVoiceProcessingEnabled { node.isVoiceProcessingInputMuted = true }
      if !keepingOutput {
        engine.stop()
        state.withLock { $0.running = false }
      } else {
        state.withLock { $0.running = engine.isRunning }
      }
      onDetached?()
    }
  }

  func teardown() {
    state.withLock { s in
      s.generation &+= 1
      s.deviceID = nil
      s.lastInterruption = nil
    }
    queue.async { [self] in
      removeListeners()
      let hadTap = state.withLock { s -> Bool in
        let was = s.tapInstalled
        s.tapInstalled = false
        return was
      }
      if hadTap { engine.inputNode.removeTap(onBus: 0) }
      engine.stop()
      state.withLock { $0.running = false }
    }
  }

  /// Serializes `VoicePlayback` node attach/start/detach on the same engine queue.
  func withPlaybackEngine<T: Sendable>(_ body: (AVAudioEngine) throws -> T) rethrows -> T {
    try queue.sync {
      let result = try body(engine)
      state.withLock { $0.running = engine.isRunning }
      return result
    }
  }

  private func installListeners(onConfigChange: @escaping @MainActor @Sendable () -> Void) {
    var addr = AudioObjectPropertyAddress(
      mSelector: kAudioHardwarePropertyDefaultInputDevice,
      mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain)
    let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
      guard let self else { return }
      let next = VoiceActivity.input
      self.state.withLock { $0.defaultInput = next }
      Task { @MainActor in onConfigChange() }
    }
    if AudioObjectAddPropertyListenerBlock(
      AudioObjectID(kAudioObjectSystemObject), &addr, queue, block) == noErr
    {
      defaultListener = block
    }
    configObserver = NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
    ) { [weak self] _ in
      guard let self else { return }
      self.queue.async {
        let running = self.engine.isRunning
        self.state.withLock { $0.running = running }
        Task { @MainActor in onConfigChange() }
      }
    }
  }

  private func removeListeners() {
    if let listener = defaultListener {
      defaultListener = nil
      var addr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultInputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain)
      AudioObjectRemovePropertyListenerBlock(
        AudioObjectID(kAudioObjectSystemObject), &addr, queue, listener)
    }
    if let observer = configObserver {
      configObserver = nil
      NotificationCenter.default.removeObserver(observer)
    }
  }

  private func runOnQueue<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
    await withCheckedContinuation { cont in
      queue.async { cont.resume(returning: work()) }
    }
  }

  private func runThrowingOnQueue<T: Sendable>(
    _ work: @escaping @Sendable () throws -> T
  ) async throws -> T {
    try await withCheckedThrowingContinuation { cont in
      queue.async {
        do { cont.resume(returning: try work()) } catch { cont.resume(throwing: error) }
      }
    }
  }
}
