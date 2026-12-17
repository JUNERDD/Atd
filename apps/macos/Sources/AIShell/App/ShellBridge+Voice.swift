import AICore

/// `voice.*` and `speech.*` bridge calls and posts extracted from ``ShellBridge``.
extension ShellBridge {
  enum VoiceBridgeCall {
    case capabilities
    case install(VoiceInstallParams)
    case start(VoiceStartParams)
    case control(VoiceControlParams)
    case revoke(VoiceRevokeParams)
    case transform(VoiceTransformParams)
    case speak(SpeechSpeakParams)
    case stopSpeech
    case brief(VoiceBriefParams)
    case stopBrief
    case confirmFrame(VoiceConfirmFrameParams)
    case discardFrame(VoiceDiscardFrameParams)
  }

  static func receiveVoiceReady(from host: WebViewHost, shell: ShellController?) {
    // Both states have an entry. An unconfigured call opens Voice settings in the panel host.
    if host === shell?.panelHost { shell?.miniPanel.configureVoice(true) }
  }

  static func receiveVoiceCall(
    _ post: VoiceCallPost, from host: WebViewHost, shell: ShellController?
  ) {
    if host === shell?.panelHost { shell?.voice.session?.update(post) }
  }

  func handleVoice(
    _ call: VoiceBridgeCall, from host: WebViewHost, document: Int, shell: ShellController
  ) async throws(BridgeError) -> JSONValue {
    try await shell.voice.handle(call, from: host, document: document)
  }
}
