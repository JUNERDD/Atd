import AICore
import AVFoundation
import Speech

final class VoiceInput {
  let driver = VoiceAudioDriver()
  private var activity: VoiceActivity?
  private var stream: AsyncThrowingStream<VoiceSamples, any Error>.Continuation?
  private var reader: Task<Void, Never>?
  private var drain: Task<Void, Never>?
  private var recognition: SFSpeechRecognitionTask?
  private var speech: SFSpeechAudioBufferRecognitionRequest?
  private var analyzer: (any VoiceAnalysis)?
  private var token = UUID()
  private var recognizer: SFSpeechRecognizer?
  private var committed = ""
  private var finishing = false
  private var captureActive = false
  private var starting = false
  var automatic: Bool { activity != nil }
  var onFailure: (VoiceStringKey) -> Void = { _ in }
  var onAudio: (Data, Double, Bool) -> Void = { _, _, _ in }
  var onLocalFrames: (Int, Double) -> Void = { _, _ in }
  var localFramesRemaining: () -> Int = { 0 }
  var onTranscript: @MainActor (String, Bool) -> Void = { _, _ in }

  /// The user authorized the default device for this session. Pausing removes the
  /// tap, not that binding: a newly connected microphone needs a new session.
  func bindDevice() async -> Bool {
    let device = await driver.bindDevice { [weak self] in
      guard let self else { return }
      if let issue = self.interruption { self.onFailure(issue) }
    }
    return device != nil
  }

  /// Instant lock-only check (never blocks `@MainActor` with TCC XPC or CoreAudio HAL IPC).
  var interruption: VoiceStringKey? {
    driver.cachedInterruption(requireRunning: captureActive)
  }

  /// Runs TCC and CoreAudio HAL queries off `@MainActor` for the periodic session monitor.
  func checkInterruption() async -> VoiceStringKey? {
    await driver.refreshInterruption(needsSpeech: recognizer != nil, requireRunning: captureActive)
  }

  static func authorizationStatus(needsSpeech: Bool) async
    -> VoiceAudioDriver.AuthorizationSnapshot
  {
    await VoiceAudioDriver.authorizationStatus(needsSpeech: needsSpeech)
  }

  func recognize(_ local: VoiceLocal) async throws -> Int {
    if #available(macOS 26, *), local.engine == .analyzer {
      let live = try await VoiceAnalyzer(
        locale: local.locale, result: onTranscript, failed: onFailure)
      guard !Task.isCancelled, driver.boundDevice != nil else {
        live.stop()
        throw CancellationError()
      }
      analyzer = live
      return Int(live.format.sampleRate)
    }
    guard local.engine == .recognizer else { throw RecordingTranscriber.Failure.unavailable }
    let recognizer = try RecordingTranscriber.recognizer(for: local.locale)
    self.recognizer = recognizer
    openSegment(recognizer)
    let rate = try await driver.inputSampleRate()
    guard !Task.isCancelled, driver.boundDevice != nil else { throw CancellationError() }
    return Int(rate)
  }

  private func openSegment(_ recognizer: SFSpeechRecognizer) {
    token = UUID()
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.shouldReportPartialResults = true
    request.requiresOnDeviceRecognition = true
    request.addsPunctuation = true
    speech = request
    let token = token
    recognition = recognizer.recognitionTask(with: request) { @Sendable [weak self] result, error in
      let text = result?.bestTranscription.formattedString
      let final = result?.isFinal == true
      let failed = error != nil
      Task { @MainActor in
        guard let self, token == self.token else { return }
        if let text {
          let snapshot = self.committed + text
          guard snapshot.utf16.count <= 100000 else { return self.onFailure(.limit) }
          if final && !self.finishing {
            self.committed = snapshot
            if let recognizer = self.recognizer { self.openSegment(recognizer) }
          }
          self.onTranscript(snapshot, final && self.finishing)
        }
        if failed && !final {
          self.onFailure(
            self.interruption ?? (self.committed.isEmpty ? .recognitionFailed : .partial))
        }
      }
    }
  }

  func prepareDuplex() async throws {
    try await driver.prepareDuplex()
  }

  /// False means that the call needs an explicit tap to begin this turn.
  func start(rate: Int, call: Bool, manualTurn: Bool = false) async throws -> Bool {
    guard stream == nil, drain == nil, !starting, let device = driver.boundDevice,
      interruption == nil
    else { throw CancellationError() }
    starting = true
    defer { starting = false }

    if call && !manualTurn {
      let detector = VoiceActivity(device: device) { [weak self] in
        guard let self else { return }
        onFailure(interruption ?? .inputFailed)
      }
      guard let detector else { return false }
      activity = detector
    }

    let queue = AsyncThrowingStream<VoiceSamples, any Error>.makeStream(
      bufferingPolicy: .bufferingOldest(16))
    stream = queue.continuation
    let plan: VoiceAudioDriver.CapturePlan
    do {
      plan = try await driver.startCapture(
        rate: rate,
        call: call,
        speechMode: speech != nil,
        analyzerFormat: analyzer?.format,
        continuation: queue.continuation)
    } catch {
      if stream != nil {
        queue.continuation.finish()
        stream = nil
      }
      activity?.stop()
      activity = nil
      throw error
    }

    guard !Task.isCancelled, stream != nil else {
      driver.detachTap(keepingOutput: false)
      activity?.stop()
      activity = nil
      throw CancellationError()
    }

    captureActive = true
    let speechBox = speech.map(SpeechRequestBox.init)
    let analyzerRef = analyzer
    let speakingFlag = activity?.speakingFlag
    let driverRef = driver
    let initialRemaining = localFramesRemaining()

    let deliver: @MainActor @Sendable (Delivery) -> Void = { [weak self] delivery in
      guard let self else { return }
      switch delivery {
      case .local(let count, let level):
        self.onLocalFrames(count, level)
      case .remote(let data, let level, let active):
        self.onAudio(data, level, active)
      case .failure(let key):
        self.onFailure(key)
      }
    }

    reader = Task.detached(priority: .userInitiated) {
      var remaining = initialRemaining
      do {
        for try await samples in queue.stream {
          guard !Task.isCancelled else { return }
          if let issue = driverRef.cachedInterruption(requireRunning: true) {
            await deliver(.failure(issue))
            return
          }
          let delivery = try Self.processOffMain(
            samples.values,
            plan: plan,
            speech: speechBox,
            analyzer: analyzerRef,
            remaining: &remaining,
            speaking: { speakingFlag?.withLock { $0 } ?? false })
          guard let delivery, !Task.isCancelled else { continue }
          await deliver(delivery)
        }
      } catch {
        if !Task.isCancelled {
          await deliver(.failure(.partial))
        }
      }
    }
    return true
  }

  private nonisolated enum Delivery: Sendable {
    case local(Int, Double)
    case remote(Data, Double, Bool)
    case failure(VoiceStringKey)
  }

  private nonisolated static func processOffMain(
    _ samples: [Float],
    plan: VoiceAudioDriver.CapturePlan,
    speech: SpeechRequestBox?,
    analyzer: (any VoiceAnalysis)?,
    remaining: inout Int,
    speaking: () -> Bool
  ) throws -> Delivery? {
    let count = AVAudioFrameCount(samples.count)
    guard let buffer = AVAudioPCMBuffer(pcmFormat: plan.source, frameCapacity: count),
      let channel = buffer.floatChannelData?.pointee
    else { throw CancellationError() }
    channel.update(from: samples, count: samples.count)
    buffer.frameLength = count
    let level = min(
      1, sqrt(samples.reduce(0.0) { $0 + Double($1 * $1) } / Double(samples.count)) * 6)
    if let speech {
      let available = min(samples.count, remaining)
      guard available > 0 else { return nil }
      buffer.frameLength = AVAudioFrameCount(available)
      speech.request.append(buffer)
      remaining -= available
      return .local(available, level)
    }
    let capacity =
      AVAudioFrameCount(ceil(Double(count) * plan.destination.sampleRate / plan.source.sampleRate))
      + 8
    guard let output = AVAudioPCMBuffer(pcmFormat: plan.destination, frameCapacity: capacity) else {
      throw CancellationError()
    }
    var error: NSError?
    let status = plan.converter.convert(to: output, error: &error, withInputFrom: Self.feed(buffer))
    guard status != .error else { throw CancellationError() }
    guard output.frameLength > 0 else { return nil }
    if let analyzer {
      let available = min(Int(output.frameLength), remaining)
      guard available > 0 else { return nil }
      output.frameLength = AVAudioFrameCount(available)
      do { try analyzer.append(output) } catch { return .failure(.partial) }
      remaining -= available
      return .local(available, level)
    } else if let data = output.int16ChannelData?.pointee {
      return .remote(Data(bytes: data, count: Int(output.frameLength) * 2), level, speaking())
    }
    throw CancellationError()
  }

  nonisolated private static func feed(_ buffer: AVAudioPCMBuffer) -> AVAudioConverterInputBlock {
    let input = ConversionInput(buffer: buffer)
    return { _, status in
      guard input.pending else {
        status.pointee = .noDataNow
        return nil
      }
      input.pending = false
      status.pointee = .haveData
      return input.buffer
    }
  }

  func pause(keepingOutput: Bool = false) {
    captureActive = false
    drain?.cancel()
    drain = nil
    reader?.cancel()
    reader = nil
    activity?.stop()
    activity = nil
    stream?.finish()
    stream = nil
    driver.detachTap(keepingOutput: keepingOutput)
  }

  /// A normal finish seals the queue and observes its terminal error before
  /// committing. Cancellation and privacy stops still discard queued samples.
  func finish(_ drained: @escaping @MainActor () -> Void) {
    captureActive = false
    activity?.stop()
    activity = nil
    let continuation = stream
    stream = nil
    driver.detachTap(keepingOutput: false) {
      continuation?.finish()
    }
    drain = Task { [weak self, reader] in
      await reader?.value
      guard let self, !Task.isCancelled else { return }
      if let issue = self.interruption { return self.onFailure(issue) }
      self.reader = nil
      self.drain = nil
      self.finishing = true
      self.speech?.endAudio()
      self.analyzer?.finish()
      drained()
    }
  }

  func stop() {
    token = UUID()
    captureActive = false
    drain?.cancel()
    drain = nil
    reader?.cancel()
    reader = nil
    activity?.stop()
    activity = nil
    stream?.finish()
    stream = nil
    driver.teardown()
    analyzer?.stop()
    analyzer = nil
    recognition?.cancel()
    recognition = nil
    recognizer = nil
    speech = nil
  }
}

// AVAudioConverter consumes the callback synchronously and serially inside convert(to:).
private nonisolated final class ConversionInput: @unchecked Sendable {
  let buffer: AVAudioPCMBuffer
  var pending = true
  init(buffer: AVAudioPCMBuffer) { self.buffer = buffer }
}

// SFSpeechAudioBufferRecognitionRequest.append(_:) is documented thread-safe by Apple.
private nonisolated final class SpeechRequestBox: @unchecked Sendable {
  let request: SFSpeechAudioBufferRecognitionRequest
  init(_ request: SFSpeechAudioBufferRecognitionRequest) { self.request = request }
}
