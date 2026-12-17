import AICore
import AIRelay
import AppKit

/// The shell admits only one active microphone or duplex voice session across documents and the
/// island; manual read-aloud (`VoiceReader`) and text transforms (`VoiceTransform`) stay separate.
final class VoiceCoordinator: NSObject {
  weak var shell: ShellController?
  var session: VoiceSession?
  var installing = false
  var miniRequest: (document: Int, until: ContinuousClock.Instant)?
  var brief: (sessionId: String, target: String)?
  enum Announcement { case shortcut, notice }
  var announcement: Announcement?
  private var locks = Set<Notification.Name>()
  var locked: Bool { !locks.isEmpty }
  var feedback = VoiceFeedback()
  lazy var reader = VoiceReader(owner: self)
  var isReading: Bool { reader.isActive }
  private var transforms: [UUID: VoiceTransform] = [:]
  lazy var island = VoiceIsland(owner: self)

  init(_ shell: ShellController) {
    self.shell = shell
    super.init()
    shell.commandProgress.island.model.voice = island
    shell.notifications?.voice = self
    let center = NSWorkspace.shared.notificationCenter
    for name in [
      NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification,
      NSWorkspace.screensDidSleepNotification,
    ] {
      center.addObserver(self, selector: #selector(lock), name: name, object: nil)
    }
    for name in [
      NSWorkspace.didWakeNotification, NSWorkspace.sessionDidBecomeActiveNotification,
      NSWorkspace.screensDidWakeNotification,
    ] {
      center.addObserver(self, selector: #selector(unlock), name: name, object: nil)
    }
    let distributed = DistributedNotificationCenter.default()
    distributed.addObserver(
      self, selector: #selector(lock), name: .init("com.apple.screenIsLocked"), object: nil)
    distributed.addObserver(
      self, selector: #selector(unlock), name: .init("com.apple.screenIsUnlocked"), object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(lock), name: NSApplication.willTerminateNotification, object: nil)
  }

  @objc private func lock(_ note: Notification) {
    locks.insert(note.name)
    reset()
  }
  /// A display can wake on the lock screen. Grant access only after every outstanding
  /// suspension has ended, without restarting any of the previous media owners.
  @objc private func unlock(_ note: Notification) {
    switch note.name {
    case NSWorkspace.didWakeNotification: locks.remove(NSWorkspace.willSleepNotification)
    case NSWorkspace.sessionDidBecomeActiveNotification:
      locks.remove(NSWorkspace.sessionDidResignActiveNotification)
    case NSWorkspace.screensDidWakeNotification:
      locks.remove(NSWorkspace.screensDidSleepNotification)
    case .init("com.apple.screenIsUnlocked"): locks.remove(.init("com.apple.screenIsLocked"))
    default: break
    }
  }
  func reset(disconnected: Bool = false) {
    miniRequest = nil
    feedback.reset()
    // Either transport may go away first. Keep the original task link when
    // the media socket already reported a failure before the control stream.
    if disconnected, let session, session.isCall {
      session.fail(.network)
    } else {
      session?.close()
    }
    cancelTransforms()
    reader.stop()
    stopBrief()
    shell?.speech.stop()
    if !disconnected { island.dismiss() }
  }

  func unload(_ host: WebViewHost?) {
    if host === shell?.panelHost {
      miniRequest = nil
      shell?.miniPanel.configureVoice(false)
      stopBrief()
    }
    reader.stop(from: host)
    for transform in Array(transforms.values) where transform.belongs(to: host) {
      transform.cancel()
    }
    if session?.host === host { session?.close() }
  }

  func panelHidden() {
    guard let panelHost = shell?.panelHost else { return }
    reader.stop(from: panelHost)
    for transform in Array(transforms.values) where transform.belongs(to: panelHost) {
      transform.cancel()
    }
    if let session, session.host === panelHost, !session.collapsed, !session.command,
      session.shared?.selecting != true
    {
      session.close()
    }
  }

  func stopReading() {
    reader.stop()
  }

  private func cancelTransforms(connectionId: String? = nil, error: String? = nil) {
    for transform in Array(transforms.values)
    where connectionId == nil || transform.connectionId == connectionId {
      transform.cancel(error: error)
    }
  }

  func incoming(files: [FileRef]? = nil, context: String? = nil) {
    guard let shell, shell.panelHost.isPageReady, !locked else { return }
    if let session, session.isCall {
      session.control(.collapse)
      return
    }
    miniRequest = (shell.panelHost.document, .now + .seconds(5))
    shell.panelHost.send(.voiceIncoming(.init(files: files, context: context)), scope: .document)
  }

  func launch(_ target: VoiceSession.Target, host: WebViewHost) throws(BridgeError) -> VoiceSession
  {
    guard let shell, !locked, host.isPageReady, !host.isClosed else { throw error(.unavailable) }
    if case .page(.trial(let trial)) = target {
      guard host === shell.settings.host, host.webView.window?.isVisible == true else {
        throw error(.unavailable)
      }
      if trial.direction == .duplex || trial.connectionId != nil || trial.configRevision != nil
        || trial.profileId != nil
      {
        guard trial.connectionId != nil, trial.profileId != nil,
          let revision = trial.configRevision,
          revision > 0
        else { throw error(.unavailable) }
      }
    } else {
      guard host === shell.panelHost else { throw error(.unavailable) }
      switch target {
      case .page(.call(let params)) where params.mini == true:
        guard let miniRequest, miniRequest.document == host.document, miniRequest.until > .now
        else { throw error(.unavailable) }
        self.miniRequest = nil
      case .command: break
      default: guard shell.panel.isVisible else { throw error(.unavailable) }
      }
    }
    guard shell.installedScreenRecording?.holdsMicrophone != true else { throw error(.busy) }
    guard session == nil else { throw error(.busy) }
    reader.stop()
    stopBrief()
    shell.speech.stop()
    island.dismiss()
    let active = VoiceSession(owner: self, target: target, host: host)
    session = active
    if active.isCall { shell.userApps.cancelSurfaceOpens(.task) }
    active.start()
    return active
  }

  func end(_ active: VoiceSession, error: String?) {
    guard session === active else { return }
    session = nil
    island.end(active, error: error)
  }

  func speechChanged(_ speaking: Bool) {
    guard !speaking else { return }
    reader.localSpeechEnded()
    if session?.localOutput == true { session?.close() }
    feedback.finished()
    announcement = nil
  }

  func stopBrief() {
    brief = nil
    if announcement == .shortcut { shell?.speech.stop() }
  }

  /// Review cards perform their own write. Only the live target of a dictated shortcut
  /// can turn a successful native receipt into speech, never a regenerated background run.
  func reviewed(_ target: String, kind: VoiceBriefParams.Kind) {
    guard let brief, brief.target == target else { return }
    Task { [weak self] in
      await self?.playBrief(brief.sessionId, kind: kind, reviewTarget: target)
    }
  }

  func playBrief(_ sessionId: String, kind: VoiceBriefParams.Kind, reviewTarget: String? = nil)
    async
  {
    guard let shell, sessionId == brief?.sessionId else { return }
    let settings = try? await shell.services.client().resolveVoice(.preferences)
    guard brief?.sessionId == sessionId else { return }
    brief = nil
    if let reviewTarget, shell.commandProgress.state.shown?.target != reviewTarget { return }
    guard settings?.commandBrief == true, session == nil, !isReading, !locked,
      !shell.speech.isSpeaking,
      shell.installedScreenRecording?.holdsMicrophone != true
    else { return }
    let key: VoiceStringKey =
      switch kind {
      case .delivered: .delivered
      case .copied: .copied
      case .written: .written
      }
    let text = ShellStrings.shared.voice(key)
    guard SpeechReader.voice(for: text) != nil else { return }
    announcement = .shortcut
    shell.speech.speak(text)
  }

  func confirm(
    _ profile: VoiceProfile, route: VoiceRoute, callTrial: Bool = false, isCall: Bool = false
  ) async -> Bool {
    guard let shell, !shell.isCapturingScreenshot, !shell.systemPanels.isOpen else { return false }
    let text = ShellStrings.shared.voice
    let data: VoiceStringKey =
      switch route.direction {
      case "duplex": callTrial ? .callTrial : .duplex
      case "input": .input
      case "transform": .transform
      default: .output
      }
    var lines = [profile.host, profile.model, text(data)]
    if profile.shareVocabulary { lines.append(text(.vocabulary)) }
    if profile.capability == "generatedSpeech" { lines.append(text(.generated)) }
    if !isCall { lines.append(text(.fees)) }
    let prompt = ConfirmationPrompt(
      title: text(.consent),
      message: lines.joined(separator: "\n"),
      buttons: [
        .init(
          title: text(route.purpose == "use" ? .allow : .allowOnce), choice: true, isDefault: true),
        .init(title: text(.cancel), choice: false, isCancel: true),
      ])
    return await shell.confirmations.ask(prompt) == true
  }

  func error(_ key: VoiceStringKey) -> BridgeError { BridgeError(ShellStrings.shared.voice(key)) }

  func handle(_ call: ShellBridge.VoiceBridgeCall, from host: WebViewHost, document: Int)
    async throws(BridgeError) -> JSONValue
  {
    guard let shell, host.document == document, host.isPageReady,
      host === shell.panelHost || host === shell.settings.host
    else { throw error(.unavailable) }
    do {
      switch call {
      case .capabilities:
        let language = try await shell.services.client().resolveVoice(.preferences).language
        return try ShellBridge.encode(await VoiceLocal.resolve(language).capabilities)
      case .install(let params):
        return try ShellBridge.encode(
          try await install(params.language, host: host, document: document))
      case .start(let params):
        return try ShellBridge.encode(launch(.page(params), host: host).ready)
      case .control(let params):
        if let session, session.host === host, params.sessionId == session.id,
          params.turnId == session.turn
            || [.end, .cancel, .mute, .speakerOff, .stopSharing, .collapse, .expand].contains(
              params.action)
        {
          session.control(params.action)
        }
      case .revoke(let params):
        guard host === shell.settings.host else { throw error(.unavailable) }
        let revokedMessage = ShellStrings.shared.voice(.revoked)
        if session?.connectionId == params.connectionId { session?.fail(.revoked) }
        reader.revoke(connectionId: params.connectionId)
        cancelTransforms(connectionId: params.connectionId, error: revokedMessage)
        try await shell.services.client().revokeVoice(params.connectionId)
      case .transform(let params):
        let transform = VoiceTransform(owner: self, host: host, document: document)
        transforms[transform.id] = transform
        defer { transforms[transform.id] = nil }
        return try ShellBridge.encode(try await transform.run(params))
      case .speak(let params):
        try await reader.speak(params, from: host, document: document)
      case .stopSpeech:
        reader.stop(from: host)
      case .brief(let params):
        if host === shell.panelHost { await playBrief(params.sessionId, kind: params.kind) }
      case .stopBrief:
        stopBrief()
      case .confirmFrame(let params):
        guard host === shell.panelHost, let session, session.host === host,
          session.id == params.sessionId, session.turn == params.turnId,
          session.operation == params.operationId,
          let file = try? await session.confirmFrame(params)
        else { throw error(.shareReview) }
        return try ShellBridge.encode(VoiceConfirmFrameResult(file: file))
      case .discardFrame(let params):
        if host === shell.panelHost, let session, session.host === host,
          session.id == params.sessionId, session.turn == params.turnId,
          session.operation == params.operationId
        {
          session.shared?.discard(params.frameId)
        }
      }
      return try ShellBridge.encode(NativeEmpty())
    } catch let refusal as BridgeError { throw refusal } catch { throw self.error(.unavailable) }
  }
}
