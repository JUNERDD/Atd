import AICore
import Foundation
import Observation

@Observable final class VoiceIsland {
  @ObservationIgnored unowned let owner: VoiceCoordinator
  @ObservationIgnored weak var session: VoiceSession?
  @ObservationIgnored var positions: [ReadingKey: Double] = [:]
  @ObservationIgnored var timer: Task<Void, Never>?
  @ObservationIgnored var lastDocument = 0
  @ObservationIgnored var endAction: VoiceEventEvent.Action?
  @ObservationIgnored var reader: (owner: UUID, key: ReadingKey, scroll: (Int) -> Void)?
  var sharing = false
  var shareArea: String?
  var expanded = false
  var manualDraft = false
  var shortcut: String?
  var phase: VoicePhase = .preparing
  var level = 0.0
  /// Non-observed mirror for display-link GPU renderers so 15 Hz audio meters never invalidate SwiftUI rows.
  @ObservationIgnored var currentLevel = 0.0
  var muted = false
  var playbackFailed = false
  var manual = false
  var preview = ""
  var start = Date()
  var state: VoiceCallPost?
  var ended: String?
  var endTime = ""
  var copied = false
  var decisionPending = false
  private var restoreExpanded = false
  var holds: Bool { ended != nil || (session != nil && !manualDraft) }
  var holdsEscape: Bool { shortcut != nil && session != nil }
  var cardHasKeyboard: Bool {
    session?.collapsed == true && expanded && progress?.island.window.isKeyWindow == true
  }
  var approval: Bool { state?.isApproval == true }
  var draft: Bool { state?.isDraft == true }
  var hasDetail: Bool { state?.body?.isEmpty == false }
  var status: VoiceStringKey {
    if approval { return .awaitingApproval }
    if muted, phase != .speaking { return .muted }
    switch phase {
    case .preparing: return .preparing
    case .ready: return .ready
    case .listening: return .listening
    case .speaking: return .speaking
    case .paused: return .paused
    case .waiting: return .waiting
    case .finalizing: return .finalizing
    }
  }
  struct ReadingKey: Hashable {
    let session: String?
    let task: String?
    let run: String?
    let request: String?
    let revision: Int?
    let page: Int?
  }
  var keyID: ReadingKey {
    // A late result can change the page number of an existing run.
    let binding = state?.requestBinding
    return ReadingKey(
      session: state?.sessionId, task: state?.taskId, run: state?.runId,
      request: binding?.requestId, revision: binding?.revision,
      page: state?.runId == nil ? state?.page : nil)
  }
  func detachReader(_ id: UUID) {
    if reader?.owner == id { reader = nil }
  }
  var progress: CommandProgressController? { owner.shell?.commandProgress }

  init(owner: VoiceCoordinator) { self.owner = owner }

  func begin(_ active: VoiceSession) {
    guard let progress else { return }
    if session !== active {
      if active.id != lastID {
        decisionPending = false
        restoreExpanded = false
        lastID = active.id
        positions.removeAll()
        start = active.began
        state = nil
        expanded = false
      }
      preview = ""
      level = 0
      currentLevel = 0
      phase = active.phase
      session = active
    }
    switch active.target {
    case .command(_, _, let id, _):
      shortcut = id
      manualDraft = id == nil
      if !manualDraft {
        VoiceOrbMetalCache.shared.prepare()
        _ = progress.showShell(.voice(carding: false), by: .voice, holding: true)
      }
    default:
      update(active)
      showCall(active)
    }
  }
  @ObservationIgnored var lastID = ""

  func update(_ active: VoiceSession, preview: String? = nil, level: Double? = nil) {
    guard session === active else { return }
    // Guard every @Observable write with equality so 15 Hz audio meter ticks never fire
    // spurious mutations for phase/muted/sharing and invalidate VoiceDraftRow or VoiceIslandView.
    let nextPhase: VoicePhase =
      active.awaitingResult && active.phase == .ready ? .waiting : active.phase
    if phase != nextPhase {
      phase = nextPhase
      if self.level != 0 { self.level = 0 }
      self.currentLevel = 0
    }
    if muted != active.muted { muted = active.muted }
    if playbackFailed != active.playbackFailed { playbackFailed = active.playbackFailed }
    if manual != active.manual { manual = active.manual }
    let nextSharing = active.shared != nil
    if sharing != nextSharing { sharing = nextSharing }
    let nextArea = active.shared?.area
    if shareArea != nextArea { shareArea = nextArea }
    if let level {
      self.currentLevel = level
      if self.level != level { self.level = level }
    }
    if let preview, self.preview != preview { self.preview = preview }
  }

  func showCall(_ active: VoiceSession) {
    guard session === active, let progress else { return }
    let old = state
    if let post = active.callState {
      if post.isWorkingOrReady {
        if old?.isRequest == true {
          state = active.lastResult
          expanded = restoreExpanded && hasDetail
        } else if let result = active.lastResult, old != result {
          state = result
          expanded = hasDetail
        }
        decisionPending = false
      } else {
        if post.isRequest, old?.isRequest != true {
          restoreExpanded = expanded
        }
        state = post
        let sameResult =
          if case .answer(let next) = post, case .answer(let prev) = old {
            next.runId == prev.runId && next.taskId == prev.taskId && next.body == prev.body
          } else {
            false
          }
        if old != post && !sameResult {
          expanded = hasDetail || post.holdsInput
          copied = false
          decisionPending = false
        }
      }
    }
    _ = progress.showShell(
      .voice(carding: expanded), by: .voice, holding: true, takingKeyboard: false)
  }

  func leave(_ active: VoiceSession) {
    guard session === active else { return }
    session = nil
    progress?.releaseShell()
  }

  func end(_ active: VoiceSession, error: String?) {
    guard let progress else { return }
    if session !== active {
      // Keep a pending draft or approval reachable after a full-window call,
      // without replacing another island or exposing it on the lock screen.
      guard active.isCall, !active.collapsed, active.inputHeld,
        !owner.locked, active.visible, !progress.islandTaken,
        active.host?.isPageReady == true, active.host?.document == active.document
      else { return }
      start = active.began
    }
    session = nil
    let wasManual = manualDraft
    manualDraft = false
    shortcut = nil
    if case .command(let key, _, let shortcut, _) = active.target {
      if progress.state.shown?.target == key, progress.state.isComposing {
        if let error {
          progress.island.model.compose.note = .failed(error)
        } else if shortcut != nil, !active.delivering {
          if let event = progress.state.press(.cancel), active.host?.document == active.document {
            progress.send(event)
          }
        }
      }
      if wasManual {
        progress.drawProgress()
      } else {
        progress.yieldKeys()
        progress.releaseShell()
      }
      return
    }
    guard active.isCall else { return }
    lastDocument = active.document
    if state == nil || active.inputHeld { state = active.callState }
    endAction = active.actionPayload(.open)
    ended = error ?? ShellStrings.shared.voice(.callEnded)
    endTime = duration(at: Date())
    expanded = false
    _ = progress.showShell(.voice(carding: false), by: .voice, holding: true)
    scheduleDismissal()
  }

  private func scheduleDismissal() {
    timer?.cancel()
    timer = Task { [weak self] in
      try? await Task.sleep(for: self?.endAction?.taskId == nil ? .milliseconds(1500) : .seconds(5))
      if !Task.isCancelled { self?.dismiss() }
    }
  }

  func dismiss() {
    guard ended != nil else { return }
    timer?.cancel()
    endAction = nil
    ended = nil
    state = nil
    progress?.releaseShell()
  }

  func finishShortcut(_ id: String) -> Bool {
    guard shortcut == id, let session else { return false }
    session.finish()
    return true
  }

  func final(_ active: VoiceSession, text: String) {
    guard active === session, let progress,
      case .command(let key, let command, let shortcut, _) = active.target,
      progress.state.shown?.target == key,
      case .compose(let shown, _) = progress.state.shown?.phase, shown == command,
      progress.island.model.compose.text.isEmpty
    else { return active.close() }
    active.delivering = true
    if shortcut == nil || active.review {
      if shortcut != nil { progress.island.model.compose.text = text }
      active.close()
      if shortcut == nil { progress.island.model.composeEvent(.text(text)) }
      return
    }
    var draft = progress.island.model.compose
    draft.text = text
    guard draft.canRun, let event = progress.state.press(.run, compose: draft.input) else {
      return active.fail(.empty)
    }
    owner.brief = (active.id, key)
    active.close()
    progress.send(
      .init(
        target: event.target, action: event.action, arguments: nil, compose: event.compose,
        voiceSessionId: active.id, adjust: nil, version: nil))
  }

  func toggle() {
    guard let session, !approval, hasDetail else { return }
    expanded.toggle()
    showCall(session)
  }

  func open() {
    guard let shell = owner.shell, state?.taskId != nil || endAction?.taskId != nil else { return }
    let host = shell.panelHost
    let document = session?.document ?? lastDocument
    func available() -> Bool {
      !owner.locked && host.document == document && host.isPageReady && !host.isClosed
    }
    guard available(), shell.presentPanelIfAvailable(), available() else {
      if ended != nil { scheduleDismissal() }
      return
    }
    if let session {
      guard session.current, session.collapsed else { return }
      session.emit(.action(.open))
      if expanded, !approval { toggle() }
    } else if let endAction {
      host.send(.voiceEvent(.action(endAction)), scope: .document)
      dismiss()
    }
  }

  func decide(_ action: VoiceAction, for displayed: VoiceCallPost.Approval) {
    let expected = VoiceCallPost.approval(displayed)
    guard !decisionPending, expanded, approval, state == expected, let session, session.current,
      session.visible, session.collapsed,
      session.callState == expected, session.id == displayed.sessionId,
      session.turn == displayed.turnId,
      session.taskId == displayed.taskId,
      action == .approve || action == .deny
    else { return }
    decisionPending = true
    session.emit(.action(action))
  }

  func duration(at date: Date) -> String {
    let seconds = max(0, Int(date.timeIntervalSince(start)))
    return String(format: "%02d:%02d", seconds / 60, seconds % 60)
  }
}
