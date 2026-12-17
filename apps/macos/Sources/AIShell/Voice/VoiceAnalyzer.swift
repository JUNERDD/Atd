import AICore
import AVFoundation
import Speech

/// A bounded live input, kept behind the same availability boundary as the file transcriber.
protocol VoiceAnalysis: AnyObject, Sendable {
  nonisolated var format: AVAudioFormat { get }
  nonisolated func append(_ buffer: AVAudioPCMBuffer) throws
  func finish()
  func stop()
}

@available(macOS 26, *)
final class VoiceAnalyzer: VoiceAnalysis {
  nonisolated let format: AVAudioFormat
  private let analyzer: SpeechAnalyzer
  nonisolated private let input: AsyncStream<AnalyzerInput>.Continuation
  private var analysis: Task<Void, Never>?

  init(
    locale: Locale, result: @escaping @MainActor (String, Bool) -> Void,
    failed: @escaping (VoiceStringKey) -> Void
  ) async throws {
    let module = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
    guard await VoiceLocal.resourceStatus(module, locale: locale) == .installed,
      let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]),
      format.channelCount == 1, format.sampleRate > 0
    else { throw RecordingTranscriber.Failure.unavailable }
    self.format = format
    let analyzer = SpeechAnalyzer(modules: [module])
    self.analyzer = analyzer
    let queue = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingOldest(16))
    input = queue.continuation
    try await analyzer.prepareToAnalyze(in: format)
    try Task.checkCancellation()
    analysis = Task {
      do {
        async let text = Self.transcript(module, result: result)
        if let end = try await analyzer.analyzeSequence(queue.stream) {
          try await analyzer.finalizeAndFinish(through: end)
        } else {
          await analyzer.cancelAndFinishNow()
        }
        let final = try await text
        guard !Task.isCancelled else { return }
        result(final, true)
      } catch {
        if !Task.isCancelled { failed(.recognitionFailed) }
      }
    }
  }

  /// Progressive results revise only the uncommitted interval. Never include a
  /// provisional suffix in the final delivered to a command or draft.
  private static func transcript(
    _ module: SpeechTranscriber, result: @escaping @MainActor (String, Bool) -> Void
  ) async throws -> String {
    var committed = ""
    for try await segment in module.results {
      try Task.checkCancellation()
      let snapshot = committed + String(segment.text.characters)
      guard snapshot.utf16.count <= 100000 else { throw RecordingTranscriber.Failure.failed }
      if segment.isFinal { committed = snapshot }
      result(snapshot, false)
    }
    return committed.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  nonisolated func append(_ buffer: AVAudioPCMBuffer) throws {
    guard case .enqueued = input.yield(AnalyzerInput(buffer: buffer)) else {
      throw RecordingTranscriber.Failure.failed
    }
  }

  func finish() { input.finish() }
  func stop() {
    analysis?.cancel()
    input.finish()
    Task { [analyzer] in await analyzer.cancelAndFinishNow() }
  }
}
