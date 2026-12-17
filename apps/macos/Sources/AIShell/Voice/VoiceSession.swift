import AICore
import AIRelay
import AVFoundation
import AppKit
import Speech

/// One active microphone or duplex voice session. A turn changes only after the current final has
/// been handed off.
final class VoiceSession {
  enum Target {
    case page(VoiceStartParams)
    case command(key: String, command: String, shortcut: String?, revision: String?)
  }

  enum Mode: Equatable {
    case dictation
    case call
    case trial(VoiceStartParams.Trial.Direction)
  }

  let id = UUID().uuidString
  var turn = UUID().uuidString
  var operation = UUID().uuidString
  var seq = 0
  let target: Target
  let mode: Mode
  let document: Int
  weak var host: WebViewHost?
  unowned let owner: VoiceCoordinator
  let input = VoiceInput()
  lazy var playback = VoicePlayback(driver: input.driver)
  var stream: VoiceStream?
  var client: ShellClient?
  var connectionId: String?
  var prepareTask: Task<Void, Never>?
  var startTask: Task<Void, Never>?
  var correctionTask: Task<Void, Never>?
  var shareTask: Task<Void, Never>?
  var monitor: Task<Void, Never>?
  var deadline: Task<Void, Never>?
  var phase: VoicePhase = .preparing
  let began = Date()
  var trial: VoiceStartParams.Trial?
  var isCall: Bool { mode == .call }
  var callTrial: Bool { mode == .trial(.duplex) }
  var outputTrial: Bool { mode == .trial(.output) }
  var routeDirection: String {
    switch mode {
    case .dictation, .trial(.input): "input"
    case .trial(.output): "output"
    case .call, .trial(.duplex): "duplex"
    }
  }
  var spoken = false
  var bargeIn = false
  var discarded = false
  var deferredBrief: String?
  var acceptedCallTurn = false
  var awaitingResult = false
  var preparingTurn = true
  var muted = false
  var speaker = true
  var playbackFailed = false
  private(set) var authorizing = false
  var collapsed = false
  var manual = false
  var manualStartRequested = false
  /// An idle timeout or explicit pause survives a late answer and an intervening approval.
  var resumeRequired = false
  var shared: VoiceShare?
  var shareInProgress = false
  var advanceAfterShare = false
  var delivering = false
  var review = false
  var recorded = 0
  var rate = 16000
  var limit = 60000
  var idle = 0
  var silence = 0
  var voiced = 0
  var started = false
  var preroll = Data()
  var lastMeter = ContinuousClock.now
  var callState: VoiceCallPost?
  var lastResult: VoiceCallPost?
  var taskId: String?
  var briefed = Set<String>()
  var localOutput = false
  var closed = false
  var island: VoiceIsland { owner.island }
  var current: Bool {
    !closed && owner.session === self && host?.document == document && host?.isPageReady == true
  }
  var command: Bool { if case .command = target { true } else { false } }
  var ready: VoiceStartResult { .init(sessionId: id, turnId: turn) }

  init(owner: VoiceCoordinator, target: Target, host: WebViewHost) {
    self.owner = owner
    self.target = target
    self.host = host
    document = host.document
    switch target {
    case .page(.call(let call)):
      mode = .call
      collapsed = call.mini == true
      taskId = call.taskId
    case .page(.trial(let trial)):
      mode = .trial(trial.direction)
      self.trial = trial
    case .page(.composer), .page(.panelAsk), .command:
      mode = .dictation
    }
  }

  func start() {
    if collapsed || command { island.begin(self) }
    monitor?.cancel()
    monitor = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(150))
        guard let self, !Task.isCancelled else { return }
        // The system picker temporarily withdraws the panel. Keep its session
        // alive without granting permission to capture or send audio.
        guard self.current, self.visible || self.shared?.selecting == true else {
          self.close()
          return
        }
        if let issue = await input.checkInterruption() {
          guard !Task.isCancelled, self.current else { return }
          fail(issue)
          return
        }
        validateSharing()
        if phase == .speaking, playback.interrupted { outputFailed() }
      }
    }
    prepareTask?.cancel()
    startTask?.cancel()
    startTask = nil
    prepareTask = Task { [weak self] in
      guard let self else { return }
      do { try await self.prepare() } catch let error as BridgeError {
        self.failure(error.message)
      } catch { if self.current { self.fail(.unavailable) } }
    }
  }

  var visible: Bool {
    guard let shell = owner.shell else { return false }
    if command || collapsed {
      if command, !commandVisible { return false }
      return island.session === self && shell.commandProgress.island.window.isVisible
        && !shell.commandProgress.island.exiting
    }
    if host === shell.panelHost { return shell.panel.isVisible }
    return host === shell.settings.host && host?.webView.window?.isVisible == true
      && host?.webView.window?.isMiniaturized == false
  }

  func set(_ phase: VoicePhase) {
    self.phase = phase
    emit(.phase())
  }
  func fail(_ key: VoiceStringKey) { failure(ShellStrings.shared.voice(key)) }
  func failure(_ message: String) {
    guard !closed else { return }
    emit(.error(message))
    close(error: message)
  }

  func close(error: String? = nil) {
    guard !closed else { return }
    emit(.closed)
    closed = true
    prepareTask?.cancel()
    startTask?.cancel()
    startTask = nil
    correctionTask?.cancel()
    shareTask?.cancel()
    monitor?.cancel()
    deadline?.cancel()
    if isCall { owner.shell?.userApps.cancelSurfaceOpens(.call(sessionId: id)) }
    input.stop()
    playback.stop()
    shared?.stop()
    preroll.removeAll()
    stream?.close()
    if localOutput { owner.shell?.speech.stop() }
    owner.end(self, error: error)
  }

  private func playLocalSample() {
    guard current, visible, let shell = owner.shell else { return close() }
    localOutput = true
    set(.speaking)
    shell.speech.speak(ShellStrings.shared.voice(.sample))
  }

  func prepare() async throws {
    guard let shell = owner.shell, current else { return }
    let client = try await shell.services.client()
    self.client = client
    let direction = routeDirection
    let route = VoiceRoute(direction: direction, trial: trial)
    let resolved = try await client.resolveVoice(route)
    guard current, visible else { return close() }
    if let trial, let id = trial.connectionId {
      guard let profile = resolved.profile, profile.connectionId == id,
        profile.profileId == trial.profileId, profile.configRevision == trial.configRevision,
        callTrial == (profile.capability == "duplex")
      else { return fail(.unavailable) }
    }
    connectionId = resolved.profile?.connectionId
    if outputTrial, resolved.profile == nil {
      return playLocalSample()
    }
    var local: VoiceLocal?
    if direction == "input", resolved.profile == nil {
      let choice = await VoiceLocal.resolve(resolved.language)
      guard current, visible else { return close() }
      guard choice.engine != .unavailable else {
        return fail(choice.assets == .unsupported ? .noLanguage : .noModel)
      }
      local = choice
    }
    if !outputTrial {
      let auth = await VoiceInput.authorizationStatus(needsSpeech: local?.engine == .recognizer)
      guard current, visible else { return close() }
      let needMic = !auth.micAuthorized
      let needsSpeech = local?.engine == .recognizer && !auth.speechAuthorized
      authorizing = needMic || needsSpeech
      defer { authorizing = false }
      do { try await MicrophoneAccess.request() } catch { return fail(.permission) }
      guard current else { return }
      if needsSpeech {
        guard await RecordingTranscriber.authorize() else { return fail(.speech) }
      }
      if needsSpeech || needMic { return fail(.retry) }
      guard await input.bindDevice() else { return fail(.noInput) }
    }
    guard current, visible else { return close() }
    if isCall {
      do { try await input.prepareDuplex() } catch {
        return fail(input.interruption ?? .echoUnavailable)
      }
    }
    wire()
    if let profile = resolved.profile {
      if !profile.consented || trial != nil || isCall {
        // The system alert temporarily takes the keyboard from a manual draft.
        // Consent can be saved, but capture still needs the original focused card.
        authorizing = true
        defer { authorizing = false }
        guard
          await owner.confirm(profile, route: route, callTrial: callTrial, isCall: isCall)
        else { return close() }
        guard current, visible else { return close() }
        try await client.allowVoice(route, profile: profile, operationId: operation)
      }
      if command, !commandVisible { return fail(.retry) }
      guard current, visible else { return close() }
      let connection = VoiceStream(client: client)
      stream = connection
      connection.onReply = { [weak self] in self?.receive($0) }
      connection.onAudio = { [weak self] data, _ in
        guard let self, current, speaker, !playbackFailed, phase == .speaking else { return }
        do { try playback.append(data) } catch { outputFailed() }
      }
      connection.onFailure = { [weak self] code in
        self?.failure(code ?? ShellStrings.shared.voice(.unavailable))
      }
      connection.open(route, profile: profile, sessionId: id, turnId: turn, operationId: operation)
    } else {
      guard let local else { return fail(.unavailable) }
      do { rate = try await input.recognize(local) } catch {
        return fail(input.interruption ?? .recognitionFailed)
      }
      listen()
    }
  }
}
