import AICore
import Foundation

/// The bridge's screenshot entry points: `screenshot.capture` and `screenshot.edit`, which run
/// ``ScreenshotTaker``'s session once nothing else needs the screen or the panel.
extension ShellController {
  /// Screenshot commands and their options stay available independently of recording setup.
  func wireScreenshots() {
    screenshots.commandOptions = { [weak self] in self?.commandOptions ?? CommandOptionsCatalog() }
    screenshots.copyShortcut = { [weak self] in
      self?.registrar?.displayLabel(for: SummonTrigger.screenshotID)
    }
    screenshots.onCommandOptionsPicked = { [weak self] id, values in
      self?.panelHost.send(
        .commandOptionsPicked(.init(id: id, arguments: values)), scope: .document)
    }
    screenshots.openCommandSettings = { [weak self] in
      self?.openSettings(commandId: nil, section: "commands")
    }
    let arbiter = deviceArbiter
    screenshots.textRuns = CaptureTextRunner(
      attachments: attachments, panelHost: panelHost,
      copy: { arbiter.writeClipboard($0, as: .screenshot) })
    // A text command's Insert ends the capture first: the overlays are gone and the app in front
    // has its field back by the time the answer is written.
    screenshots.writeAnswer = { [weak self] answer in
      Task { _ = await self?.writeAnswer(answer, mode: .cursor) }
    }
    screenshots.showCopied = { [weak self] in
      self?.commandProgress.longScreenshot.showCopied()
    }
    screenshots.showSaved = { [weak self] folder in
      self?.commandProgress.longScreenshot.showSaved(to: folder)
    }
    screenshots.showSaveFailed = { [weak self] message in
      self?.commandProgress.longScreenshot.showFailed(message)
    }
    screenshots.saveFolderURL = { ScreenshotPreferences.shared.currentSaveFolderURL() }
    screenshots.chooseSaveFile = { [weak self] suggestedName, contentType in
      await self?.systemPanels.chooseSaveFile(
        suggestedName: suggestedName, contentType: contentType, aboveIsland: true)
    }
    screenshots.confirmAction = { fromComposer in
      ScreenshotPreferences.shared.effectiveConfirmAction(fromComposer: fromComposer)
    }
    screenshots.longScreenshotConfirm = {
      ScreenshotPreferences.shared.longScreenshotConfirm
    }
  }

  /// `screenshot.capture`, which hides the panel while it runs. A summon still moving the panel
  /// would fight over it, and an open file dialog or confirmation would sit beneath the
  /// overlays, so the call is refused then.
  func captureScreenshotInput() async throws(BridgeError) -> ScreenshotCaptureResult {
    try checkScreenshotAllowed()
    return try await screenshots.captureImage()
  }

  /// `screenshot.capture` with its params (architecture B2): the screenshot shortcut's and the
  /// mini panel's capture with the command row, or one that opens in record mode. The field in
  /// front is recorded in the summoner's write targets, where `text.write` finds it.
  func captureScreenshot(_ request: ScreenshotRequest) async throws(BridgeError)
    -> ScreenshotOutcome
  {
    try checkScreenshotAllowed()
    if request.toolbar {
      installScreenRecording()
      installLongScreenshots()
    }
    let outcome = try await screenshots.capture(request, writeTargets: summoner.writeTargets)
    if case .attached(let shot) = outcome, shot.launch == .voice {
      // Only the final, annotated pixels. Never include selection, ambient context or write targets.
      guard voice.session == nil, panelHost.isPageReady, !voice.locked else {
        throw BridgeError(ShellStrings.shared.voice(.busy))
      }
      voice.incoming(files: [shot.file])
      return .cancelled
    }
    return outcome
  }

  /// `screenshot.edit`, under the same conditions as a capture.
  func editScreenshot(resourceId: String) async throws(BridgeError) -> ScreenshotEditResult {
    try checkScreenshotAllowed()
    return try await screenshots.edit(resourceId: resourceId)
  }

  private func checkScreenshotAllowed() throws(BridgeError) {
    guard !summoner.isSummoning else {
      throw BridgeError("The panel is still opening; try again.")
    }
    guard !systemPanels.isOpen, !confirmations.isShowing else {
      throw BridgeError("Close the open dialog before taking a screenshot.")
    }
  }

  /// A capture session covers every display; calls that would open a dialog wait for it.
  var isCapturingScreenshot: Bool { screenshots.isCapturing }
}
