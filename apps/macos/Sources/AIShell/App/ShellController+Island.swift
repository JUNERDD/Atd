import AICore
import AppKit

/// The command island's ties to the rest of the shell: the shortcuts' hold, which summons
/// through ``Summoner``, the cards handing the keyboard back to the field the command came from,
/// and the compose card's attaching.
extension ShellController {
  /// Capture shortcuts stop the current recording before a summon can capture selection,
  /// open overlays or close a card. A repeated screenshot shortcut copies its current selection.
  /// Processing consumes repeated presses until it finishes.
  func pressShortcut(_ id: String) {
    if voice.island.finishShortcut(id) { return }
    let trigger = SummonTrigger(hotKeyID: id)
    if trigger == .screenshot || trigger == .recordScreen,
      let recording = installedScreenRecording, recording.isBusy
    {
      recording.stop()
      return
    }
    if trigger == .screenshot, screenshots.isCapturing {
      screenshots.copyFromShortcut()
      return
    }
    shortcutHolds.pressed(id)
  }

  func makeShortcutHolds() -> ShortcutHolds {
    ShortcutHolds(
      catalog: { [weak self] in self?.commandOptions ?? CommandOptionsCatalog() },
      summon: { [weak self] trigger, held in
        self?.summoner.summon(trigger, held: held) ?? false
      },
      progress: commandProgress)
  }

  /// The compose card attaches as the page's calls do: a screenshot through the capture
  /// `screenshot.capture` runs, under its conditions (refused while the panel is still opening
  /// or a dialog is open), and files through the chooser and import `files.pick` runs; a refused
  /// screenshot's note opens the Screen Recording pane as the welcome guide does.
  func composeAttachments() -> ComposeAttachments {
    ComposeAttachments(
      screenshot: { [weak self] () async throws(BridgeError) -> ScreenshotCaptureResult in
        guard let self else { return .notOk(.init(reason: .cancelled)) }
        return try await captureScreenshotInput()
      },
      pickFiles: { [weak self] () async throws(BridgeError) -> ResourceImportResponse in
        guard let modules = self?.modules else { return .empty }
        return try await ShellBridge.unlessBusy(.empty) { () async throws(ShellFailure) in
          try await modules.importFiles(.attachments, for: .renderer)
        }
      },
      openScreenRecordingSettings: { [weak self] in self?.screenRecording.openSystemSettings() })
  }

  /// The answer card's Insert (at the cursor, or after a selection) or Replace: the app the
  /// person works in, frontmost since the island never activates Atd, takes the keyboard back
  /// from the card and gets the answer in its focused field, captured afresh
  /// (``write(_:mode:into:typing:animation:)``), with the person's typing settings.
  func writeAnswer(_ answer: String, mode: TextWriteParams.Mode) async -> AnswerWriteOutcome {
    let front = NSWorkspace.shared.frontmostApplication.flatMap {
      $0 == NSRunningApplication.current ? nil : $0
    }
    let writeTargets = summoner.writeTargets
    return await write(
      answer, mode: mode, into: front, typing: writeTargets.typesAnswers,
      animation: writeTargets.animatesTyping)
  }

  /// A card closed (the options card without running, the answer card): the field the command
  /// was summoned from gets the keyboard back, its selection as it was
  /// (``TextWriter/returnFocus(to:)``). A target that expired, a capture session or file dialog
  /// in front, or another app the person moved to meanwhile (the answer card stays when its
  /// window gives up the keyboard) leaves the keyboard where it is.
  func returnFocus(to targetID: String) {
    guard !screenshots.isCapturing, !systemPanels.isOpen,
      let target = summoner.writeTargets.target(targetID),
      NSWorkspace.shared.frontmostApplication?.processIdentifier == target.pid
    else { return }
    Task { await TextWriter.returnFocus(to: target) }
  }
}
