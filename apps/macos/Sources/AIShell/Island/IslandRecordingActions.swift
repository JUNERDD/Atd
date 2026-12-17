import AICore
import AppKit
import SwiftUI

extension VoiceCoordinator {
  /// A card can be replaced or re-trimmed during import. The consent belongs to the visible range.
  func startRecordingCall(_ card: IslandRecordingCardModel) {
    guard let host = shell?.installedScreenRecording, session == nil, !locked else { return }
    card.pause()
    let range = card.state.trim
    Task { [weak self, weak card] in
      guard let files = await host.exportForCall(range: range),
        let self, let card, self.shell?.commandProgress.island.model.recordingCard === card,
        card.state.trim == range
      else { return }
      self.receiveExport(files)
    }
  }

  func startLongScreenshotCall(_ card: IslandLongScreenshotCardModel) {
    guard let host = shell?.installedLongScreenshots, session == nil, !locked else { return }
    let kept = card.state.kept
    Task { [weak self, weak card] in
      guard let files = await host.exportForCall(kept: kept),
        let self, let card,
        self.shell?.commandProgress.island.model.longScreenshotCard === card,
        card.state.kept == kept
      else { return }
      self.receiveExport(files)
    }
  }

  private func receiveExport(_ files: [FileRef]) {
    guard !files.isEmpty, !locked, session == nil, shell?.panelHost.isPageReady == true else {
      NSSound.beep()
      return
    }
    incoming(files: files)
  }
}

/// Timestamps use the original timeline so the user can check an observation against the player.
struct RecordingActions: View {
  let card: IslandRecordingCardModel
  let voice: VoiceCoordinator
  @State private var hovered = false
  @State private var reviewTask: Task<Void, Never>?

  var body: some View {
    let strings = ShellStrings.shared
    Menu {
      Button(strings.voice(.steps)) { card.asking.ask(strings.voice(.askGuide)) }
      Button(strings.voice(.repro)) { card.asking.ask(strings.voice(.askRepro)) }
      Divider()
      Button(strings.voice(.automation)) { startReview() }
    } label: {
      Text(verbatim: strings.voice(.demo))
        .font(.system(size: 12, weight: .medium))
        .lineLimit(1)
        .foregroundStyle(.primary)
        .padding(.horizontal, 8)
        .frame(height: IslandMetrics.controlSide)
        .background { IslandWash(level: hovered ? 0.14 : 0.08, shape: Capsule()) }
    }
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
    .modifier(FloatingHover { hovered = $0 })
    .accessibilityLabel(Text(verbatim: strings.voice(.demo)))
    .onDisappear {
      reviewTask?.cancel()
      reviewTask = nil
    }
  }

  private func startReview() {
    guard let shell = voice.shell, !voice.locked, !shell.isCapturingScreenshot,
      !shell.confirmations.isShowing, !shell.systemPanels.isOpen, reviewTask == nil
    else {
      NSSound.beep()
      return
    }
    card.pause()
    let trim = card.state.trim
    let initialSteps = card.source.steps.filter { trim.range.contains($0.time) }
      .map { "\(RecordingClock.text($0.time))  \($0.text)" }.joined(separator: "\n")
    reviewTask = Task {
      defer {
        reviewTask = nil
        shell.commandProgress.recording.restoreKeyboardAfterModal()
      }
      await runReviewModal(shell: shell, trim: trim, initialSteps: initialSteps)
    }
  }

  private func runReviewModal(
    shell: ShellController, trim: RecordingTrim, initialSteps: String
  ) async {
    let strings = ShellStrings.shared
    let alert = NSAlert()
    alert.messageText = strings.voice(.automation)
    alert.informativeText = strings.voice(.reviewSteps)
    let scroll = FloatingNativeScrollView(frame: NSRect(x: 0, y: 0, width: 390, height: 230))
    scroll.borderType = .bezelBorder
    let notes = NSTextView(frame: NSRect(origin: .zero, size: scroll.contentSize))
    notes.isRichText = false
    notes.isAutomaticQuoteSubstitutionEnabled = false
    notes.isVerticallyResizable = true
    notes.autoresizingMask = [.width]
    notes.textContainer?.widthTracksTextView = true
    notes.font = .systemFont(ofSize: 13)
    notes.textContainerInset = .init(width: 6, height: 6)
    notes.string = initialSteps
    scroll.documentView = notes
    alert.accessoryView = scroll
    alert.window.initialFirstResponder = notes
    let create = alert.addButton(withTitle: strings.voice(.automation))
    create.keyEquivalent = "\r"
    let cancel = alert.addButton(withTitle: strings.voice(.cancel))
    cancel.keyEquivalent = "\u{1b}"
    alert.window.level = .floating

    while await shell.confirmations.runModal(alert) == .alertFirstButtonReturn {
      let steps = notes.string.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !Task.isCancelled, !voice.locked,
        shell.commandProgress.island.model.recordingCard === card, card.state.trim == trim
      else { return }
      guard !steps.isEmpty, steps.utf16.count <= 32000 else {
        NSSound.beep()
        continue
      }
      shell.openSettingsSection("automations")
      shell.settings.host?.send(.voiceAutomation(.init(steps: steps)))
      return
    }
  }
}
