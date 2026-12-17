import AICore
import AIRelay
import Foundation

/// Observe notices after notification policy. Speech is deliberately outside the feed's ack path.
final class VoiceFeedback {
  private var since = Date()
  private var recent = Set<String>()
  private var pending: [String: TaskNotice] = [:]
  private var speaking: TaskNotice?

  func reset() {
    since = Date()
    recent.removeAll()
    pending.removeAll()
    speaking = nil
  }

  func resolve(_ notice: TaskNotice, owner: VoiceCoordinator) {
    if pending[notice.taskId]?.request == notice.request {
      pending.removeValue(forKey: notice.taskId)
    }
    if speaking?.taskId == notice.taskId, speaking?.request == notice.request {
      speaking = nil
      if owner.announcement == .notice { owner.shell?.speech.stop() }
    }
  }

  func recheck(owner: VoiceCoordinator, notifications: ShellNotifications) {
    pending = pending.filter { notifications.allowsVoice($0.value) }
    guard let speaking, !notifications.allowsVoice(speaking) else { return }
    self.speaking = nil
    if owner.announcement == .notice { owner.shell?.speech.stop() }
  }

  func announce(_ notice: TaskNotice, owner: VoiceCoordinator) {
    guard [.needsInput, .needsConfirmation, .failed].contains(notice.kind),
      let created = try? Date(
        notice.createdAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)),
      created > since, created.timeIntervalSinceNow > -15,
      recent.insert(notice.id).inserted
    else { return }
    if recent.count > 4 * TaskNotice.maxPending {
      recent = [notice.id]
      since = created
    }
    let key = notice.taskId
    pending[key] = notice
    Task { [weak self, weak owner] in
      guard let self, let owner, let shell = owner.shell, let notifications = shell.notifications
      else { return }
      defer { if pending[key]?.id == notice.id { pending.removeValue(forKey: key) } }
      guard owner.session == nil, !owner.isReading, !owner.locked, !shell.speech.isSpeaking,
        notifications.allowsVoice(notice),
        let prefs = try? await shell.services.client().resolveVoice(.preferences),
        prefs.feedback == "important", await notifications.state().permission == .allowed,
        pending[key]?.id == notice.id,
        notifications.allowsVoice(notice), owner.session == nil, !owner.isReading, !owner.locked,
        !shell.speech.isSpeaking,
        shell.installedScreenRecording?.holdsMicrophone != true, created.timeIntervalSinceNow > -15
      else { return }
      let text = ShellStrings.shared.voice(.notice)
      guard SpeechReader.voice(for: text) != nil else { return }
      speaking = notice
      owner.announcement = .notice
      shell.speech.speak(text)
    }
  }

  func finished() { speaking = nil }
}
