import AICore
import AppKit

extension CommandProgressController {
  func startVoice(_ params: CommandProgressShowParams, phase: CommandProgressState.Phase) -> Bool {
    guard case .compose(let compose) = params.state, case .compose(let command, _) = phase,
      compose.voiceWhenEmpty == true,
      let shortcut = compose.shortcutId, let revision = compose.commandRevision,
      let voice = island.model.voice, let shell = voice.owner.shell
    else { return false }
    guard state.shown?.target != params.target || !state.isComposing else { return true }
    guard (state.drawsProgress || state.recordingYields) && !voice.holds else { return false }
    do {
      _ = try voice.owner.launch(
        .command(
          key: params.target, command: command, shortcut: shortcut, revision: revision),
        host: shell.panelHost)
      prepareReview(phase, target: params.target)
      island.model.compose = ComposeDraft()
      state.show(target: params.target, phase: phase)
      settleReviewNotice()
      return true
    } catch {
      present(target: params.target, phase: phase, composeNote: .failed(error.message))
      return true
    }
  }

  func dictate() {
    guard let voice = island.model.voice, let shell = voice.owner.shell,
      let shown = state.shown, case .compose(let command, _) = shown.phase,
      !attaching, state.drawsProgress, island.window.isKeyWindow,
      island.editingField?.hasMarkedText() != true, island.model.compose.text.isEmpty
    else { return }
    do {
      _ = try voice.owner.launch(
        .command(key: shown.target, command: command, shortcut: nil, revision: nil),
        host: shell.panelHost)
    } catch {
      island.model.compose.note = .failed(error.message)
      drawProgress()
    }
  }
}

extension VoiceSession {
  var commandVisible: Bool {
    guard case .command(let key, let name, let shortcut, _) = target,
      let progress = island.progress, progress.state.shown?.target == key,
      case .compose(let shown, _) = progress.state.shown?.phase, shown == name,
      progress.island.model.compose.text.isEmpty
    else { return false }
    if shortcut != nil { return true }
    return progress.state.drawsProgress && island.manualDraft
      && (authorizing || progress.island.window.isKeyWindow)
  }

  func matches(_ params: CommandProgressShowParams) -> Bool {
    guard case .command(let key, let command, let shortcut, let revision) = target,
      case .compose(let incoming) = params.state, key == params.target, command == incoming.command
    else { return false }
    return incoming.commandRevision == revision && incoming.shortcutId == shortcut
      && (incoming.voiceWhenEmpty == true) == (shortcut != nil)
  }
}
