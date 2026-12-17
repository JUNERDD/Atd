import AICore
import AIRelay
import AVFAudio
import Foundation

/// Manual `speech.speak` / `speech.stop` playback owner, kept separate from ``VoiceCoordinator/session``
/// so read-aloud never masquerades as microphone capture or blocks screen recording.
final class VoiceReader {
  private final class Job {
    weak var host: WebViewHost?
    let document: Int
    var connectionId: String?
    var usesLocalSpeech = false
    var task: Task<Void, Never>?
    var monitor: Task<Void, Never>?
    var stream: VoiceStream?
    var playback: VoicePlayback?
    var ready: CheckedContinuation<Void, any Error>?
    var stopped = false

    init(host: WebViewHost, document: Int) {
      self.host = host
      self.document = document
    }
  }

  unowned let owner: VoiceCoordinator
  private var job: Job?
  private(set) var isSpeaking = false
  var isActive: Bool { job != nil }

  init(owner: VoiceCoordinator) { self.owner = owner }

  func speak(_ params: SpeechSpeakParams, from host: WebViewHost, document: Int)
    async throws(BridgeError)
  {
    guard !params.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw owner.error(.empty)
    }
    guard !(params.local == true && params.generatedSpeech == true) else {
      throw owner.error(.unavailable)
    }
    guard let shell = owner.shell, !owner.locked, host === shell.panelHost,
      host.document == document, host.isPageReady, !host.isClosed, shell.panel.isVisible
    else { throw owner.error(.unavailable) }
    guard owner.session == nil, shell.installedScreenRecording?.holdsMicrophone != true else {
      throw owner.error(.busy)
    }

    if params.local == true {
      stopCurrent(error: owner.error(.cancel), keepSpeakingState: isSpeaking)
      let active = Job(host: host, document: document)
      job = active
      startLocalPlayback(active, text: params.text)
      return
    }

    stop()
    let active = Job(host: host, document: document)
    job = active
    do {
      try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation {
          (continuation: CheckedContinuation<Void, any Error>) in
          guard !active.stopped, self.job === active else {
            continuation.resume(throwing: owner.error(.cancel))
            return
          }
          active.ready = continuation
          active.task = Task { [weak self] in
            await self?.prepare(active, params: params)
          }
        }
      } onCancel: {
        Task { @MainActor [weak self, weak active] in
          guard let self, let active, self.job === active else { return }
          self.stop()
        }
      }
    } catch let error as BridgeError {
      throw error
    } catch {
      throw owner.error(.unavailable)
    }
  }

  func stop(from host: WebViewHost? = nil, error: BridgeError? = nil) {
    if let host, job?.host !== host { return }
    stopCurrent(error: error ?? owner.error(.cancel), keepSpeakingState: false)
  }

  func revoke(connectionId: String) {
    guard job?.connectionId == connectionId else { return }
    stopCurrent(error: owner.error(.revoked), keepSpeakingState: false)
  }

  func localSpeechEnded() {
    guard let active = job, active.usesLocalSpeech else { return }
    finish(active, error: nil)
  }

  private func startLocalPlayback(_ active: Job, text: String) {
    guard let shell = owner.shell else { return }
    owner.stopBrief()
    owner.announcement = nil
    guard !active.stopped, job === active else { return }
    active.usesLocalSpeech = true
    setSpeaking(true)
    shell.speech.speak(text)
  }

  private func stillValid(_ active: Job) -> Bool {
    guard let shell = owner.shell, !active.stopped, !Task.isCancelled, job === active,
      !owner.locked, owner.session == nil,
      shell.installedScreenRecording?.holdsMicrophone != true,
      let host = active.host, host === shell.panelHost, host.document == active.document,
      host.isPageReady, !host.isClosed, shell.panel.isVisible
    else { return false }
    return true
  }

  private func prepare(_ active: Job, params: SpeechSpeakParams) async {
    guard let shell = owner.shell, stillValid(active) else {
      return finish(active, error: owner.error(.cancel))
    }
    do {
      let client = try await shell.services.client()
      let route = VoiceRoute(direction: "output")
      let resolved = try await client.resolveVoice(route)
      guard stillValid(active) else { return finish(active, error: owner.error(.cancel)) }
      guard let profile = resolved.profile else {
        guard params.generatedSpeech != true else {
          return finish(active, error: owner.error(.unavailable))
        }
        startLocalPlayback(active, text: params.text)
        guard !active.stopped, job === active else { return }
        resumeReady(active)
        return
      }
      guard (profile.capability == "generatedSpeech") == (params.generatedSpeech == true),
        params.text.utf16.count <= 16384
      else { return finish(active, error: owner.error(.unavailable)) }
      active.connectionId = profile.connectionId
      let operationId = UUID().uuidString
      if !profile.consented {
        guard await owner.confirm(profile, route: route) else {
          return finish(active, error: owner.error(.cancel))
        }
        guard stillValid(active) else { return finish(active, error: owner.error(.cancel)) }
        try await client.allowVoice(route, profile: profile, operationId: operationId)
        guard stillValid(active) else { return finish(active, error: owner.error(.cancel)) }
      }
      openCloudPlayback(
        active, text: params.text, route: route, profile: profile,
        operationId: operationId, client: client)
    } catch let error as BridgeError {
      finish(active, error: error)
    } catch {
      finish(active, error: owner.error(.unavailable))
    }
  }

  private func openCloudPlayback(
    _ active: Job, text: String, route: VoiceRoute, profile: VoiceProfile, operationId: String,
    client: ShellClient
  ) {
    let playback = VoicePlayback(engine: AVAudioEngine())
    let connection = VoiceStream(client: client)
    active.playback = playback
    active.stream = connection
    playback.ended = { [weak self, weak active] in
      guard let self, let active else { return }
      self.finish(active, error: nil)
    }
    playback.failed = { [weak self, weak active] in
      guard let self, let active else { return }
      self.finish(active, error: self.owner.error(.unavailable))
    }
    connection.onAudio = { [weak self, weak active] data, _ in
      guard let self, let active, self.job === active, self.isSpeaking else { return }
      do { try playback.append(data) } catch {
        self.finish(active, error: self.owner.error(.unavailable))
      }
    }
    connection.onFailure = { [weak self, weak active] code in
      guard let self, let active else { return }
      self.finish(active, error: BridgeError(code ?? ShellStrings.shared.voice(.unavailable)))
    }
    connection.onReply = { [weak self, weak active] frame in
      guard let self, let active, self.stillValid(active) else { return }
      switch frame.type {
      case "ready":
        connection.speak(text)
      case "audioStart":
        guard let rate = frame.rate else {
          return self.finish(active, error: self.owner.error(.unavailable))
        }
        do {
          self.owner.stopBrief()
          self.owner.announcement = nil
          self.owner.shell?.speech.stop()
          try playback.begin(rate: rate, pcm: frame.format == "pcm16")
          self.setSpeaking(true)
          self.resumeReady(active)
        } catch {
          self.finish(active, error: self.owner.error(.unavailable))
        }
      case "done":
        connection.close()
        do { try playback.finish() } catch {
          self.finish(active, error: self.owner.error(.unavailable))
        }
      default:
        self.finish(active, error: self.owner.error(.unavailable))
      }
    }
    active.monitor = Task { [weak self, weak active] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(150))
        guard let self, let active, self.job === active else { return }
        if !self.stillValid(active) || (self.isSpeaking && playback.interrupted) {
          self.finish(active, error: self.owner.error(.unavailable))
          return
        }
      }
    }
    connection.open(
      route, profile: profile, sessionId: UUID().uuidString, turnId: UUID().uuidString,
      operationId: operationId)
  }

  private func resumeReady(_ active: Job) {
    active.ready?.resume()
    active.ready = nil
  }

  private func stopCurrent(error: BridgeError, keepSpeakingState: Bool) {
    guard let active = job else { return }
    finish(
      active, error: error, stopLocalEngine: !keepSpeakingState,
      keepSpeakingState: keepSpeakingState)
  }

  private func finish(
    _ active: Job, error: BridgeError?, stopLocalEngine: Bool = true,
    keepSpeakingState: Bool = false
  ) {
    guard !active.stopped else { return }
    active.stopped = true
    let wasLocal = active.usesLocalSpeech
    active.usesLocalSpeech = false
    if job === active { job = nil }
    active.task?.cancel()
    active.monitor?.cancel()
    active.stream?.close()
    active.playback?.stop()
    if wasLocal, stopLocalEngine { owner.shell?.speech.stop() }
    if !keepSpeakingState, job == nil { setSpeaking(false) }
    if let ready = active.ready {
      active.ready = nil
      ready.resume(throwing: error ?? owner.error(.cancel))
    }
  }

  private func setSpeaking(_ next: Bool) {
    guard isSpeaking != next else { return }
    isSpeaking = next
    owner.shell?.broadcast(.speechState(.init(speaking: next)))
  }
}
