import AICore
import AIRelay
import AVFoundation
import AppKit
import Speech

/// Resolve the same locale for the Settings indicator, a local trial and dictation.
/// Model residency is only observable for SpeechAnalyzer. A legacy recognizer's
/// on-device capability is not proof that a downloadable model is installed.
struct VoiceLocal {
  let locale: Locale
  let engine: VoiceCapabilitiesResult.Engine
  let assets: VoiceCapabilitiesResult.Assets
  let model: Locale?

  /// The per-module inventory can report .supported for a locale already installed
  /// on this Mac. Check the exact transcriber locale before offering a download.
  @available(macOS 26, *)
  static func resourceStatus(_ module: SpeechTranscriber, locale: Locale) async
    -> VoiceCapabilitiesResult.Assets
  {
    switch await AssetInventory.status(forModules: [module]) {
    case .installed: return .installed
    case .downloading: return .downloading
    case .supported:
      let installed = await SpeechTranscriber.installedLocales
      return installed.contains(locale) ? .installed : .missing
    case .unsupported: return .unsupported
    @unknown default: return .unknown
    }
  }

  static func resolve(_ language: String) async -> Self {
    let requested =
      ["auto", "system"].contains(language)
      ? RecordingTranscriber.preferredLocale : Locale(identifier: language)
    var assets = VoiceCapabilitiesResult.Assets.unknown
    var model: Locale?
    if #available(macOS 26, *),
      let supported = await RecordingTranscriber.supportedAnalyzerLocale(for: requested)
    {
      model = supported
      let module = SpeechTranscriber(locale: supported, preset: .progressiveTranscription)
      assets = await resourceStatus(module, locale: supported)
      if assets == .installed {
        return Self(locale: supported, engine: .analyzer, assets: .installed, model: supported)
      }
    }
    if let legacy = try? RecordingTranscriber.recognizer(for: requested) {
      return Self(locale: legacy.locale, engine: .recognizer, assets: assets, model: model)
    }
    return Self(
      locale: model ?? requested, engine: .unavailable,
      assets: model == nil ? .unsupported : assets, model: model)
  }

  var capabilities: VoiceCapabilitiesResult {
    VoiceCapabilitiesResult(
      device: AVCaptureDevice.default(for: .audio)?.localizedName ?? "",
      microphone: AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
      speech: SFSpeechRecognizer.authorizationStatus() == .authorized,
      installed: assets == .installed, language: locale.identifier,
      engine: engine, assets: assets)
  }
}

extension VoiceCoordinator {
  func install(_ language: String, host: WebViewHost, document: Int) async throws
    -> VoiceInstallResult
  {
    guard #available(macOS 26, *), let shell, !installing else { throw error(.unavailable) }
    func visible() -> Bool {
      host === shell.settings.host && host.document == document && host.isPageReady
        && host.webView.window?.isVisible == true && host.webView.window?.isMiniaturized == false
        && !locked && !Task.isCancelled
    }
    guard visible() else { throw error(.unavailable) }
    installing = true
    defer { installing = false }
    let client = try await shell.services.client()
    let selected = try await client.resolveVoice(.preferences).language
    let local = await VoiceLocal.resolve(selected)
    guard visible(), local.locale.identifier == language, local.assets == .missing,
      let model = local.model
    else { throw error(.unavailable) }
    guard !shell.isCapturingScreenshot, !shell.systemPanels.isOpen, !shell.confirmations.isShowing
    else { throw error(.busy) }
    let text = ShellStrings.shared.voice
    let prompt = ConfirmationPrompt(
      title: text(.installModel),
      message: model.identifier + "\n" + text(.modelDownload),
      buttons: [
        .init(title: text(.download), choice: true, isDefault: true),
        .init(title: text(.cancel), choice: false, isCancel: true),
      ])
    guard let approved = await shell.confirmations.ask(prompt), visible() else {
      throw error(.unavailable)
    }
    guard approved else { return .init(started: false) }
    guard try await client.resolveVoice(.preferences).language == selected, visible() else {
      throw error(.unavailable)
    }
    do {
      try await RecordingTranscriber.installAnalyzer(for: model, preset: .progressiveTranscription)
      guard await VoiceLocal.resolve(selected).assets == .installed else { throw error(.speech) }
      return .init(started: true)
    } catch { throw self.error(.downloadFailed) }
  }
}
