import AICore
import Foundation

extension VoiceCallPost {
  struct RequestBinding: Equatable {
    let sessionId: String
    let taskId: String
    let runId: String
    let requestId: String
    let revision: Int
  }

  var sessionId: String {
    switch self {
    case .working(let v): v.sessionId
    case .ready(let v): v.sessionId
    case .answer(let v): v.sessionId
    case .receipt(let v): v.sessionId
    case .approval(let v): v.sessionId
    case .draft(let v): v.sessionId
    case .question(let v): v.sessionId
    case .retryDecision(let v): v.sessionId
    }
  }

  var turnId: String {
    switch self {
    case .working(let v): v.turnId
    case .ready(let v): v.turnId
    case .answer(let v): v.turnId
    case .receipt(let v): v.turnId
    case .approval(let v): v.turnId
    case .draft(let v): v.turnId
    case .question(let v): v.turnId
    case .retryDecision(let v): v.turnId
    }
  }

  var taskId: String? {
    switch self {
    case .working(let v): v.taskId
    case .ready(let v): v.taskId
    case .answer(let v): v.taskId
    case .receipt(let v): v.taskId
    case .approval(let v): v.taskId
    case .draft(let v): v.taskId
    case .question(let v): v.taskId
    case .retryDecision(let v): v.taskId
    }
  }

  var runId: String? {
    switch self {
    case .working(let v): v.runId
    case .ready(let v): v.runId
    case .answer(let v): v.runId
    case .receipt(let v): v.runId
    case .approval(let v): v.runId
    case .draft(let v): v.runId
    case .question(let v): v.runId
    case .retryDecision(let v): v.runId
    }
  }

  var requestBinding: RequestBinding? {
    switch self {
    case .approval(let v):
      .init(
        sessionId: v.sessionId, taskId: v.taskId, runId: v.runId, requestId: v.requestId,
        revision: v.revision)
    case .draft(let v):
      .init(
        sessionId: v.sessionId, taskId: v.taskId, runId: v.runId, requestId: v.requestId,
        revision: v.revision)
    case .question(let v):
      .init(
        sessionId: v.sessionId, taskId: v.taskId, runId: v.runId, requestId: v.requestId,
        revision: v.revision)
    case .retryDecision(let v):
      .init(
        sessionId: v.sessionId, taskId: v.taskId, runId: v.runId, requestId: v.requestId,
        revision: v.revision)
    case .working, .ready, .answer, .receipt:
      nil
    }
  }

  var holdsInput: Bool {
    switch self {
    case .approval, .draft: true
    default: false
    }
  }

  var isRequest: Bool {
    switch self {
    case .approval, .draft, .question: true
    default: false
    }
  }

  var isApproval: Bool { if case .approval = self { true } else { false } }
  var isDraft: Bool { if case .draft = self { true } else { false } }
  var isWorkingOrReady: Bool {
    switch self {
    case .working, .ready: true
    default: false
    }
  }

  var title: String? {
    switch self {
    case .answer(let v): v.title
    case .receipt(let v): v.title
    case .approval(let v): v.title
    case .draft(let v): v.title
    case .question(let v): v.title
    case .working, .ready, .retryDecision: nil
    }
  }

  var body: String? {
    switch self {
    case .answer(let v): v.body
    case .receipt(let v): v.body
    case .approval(let v): v.body
    case .draft(let v): v.body
    case .question(let v): v.body
    case .working, .ready, .retryDecision: nil
    }
  }

  var page: Int? {
    switch self {
    case .answer(let v): v.page
    case .receipt(let v): v.page
    default: nil
    }
  }

  var total: Int? {
    switch self {
    case .answer(let v): v.total
    case .receipt(let v): v.total
    default: nil
    }
  }

  var brief: String? {
    switch self {
    case .answer(let v): v.brief
    case .question(let v): v.brief
    default: nil
    }
  }

  var briefKey: String? {
    switch self {
    case .answer(let v): "\(v.runId)/answer/"
    case .question(let v): "\(v.runId)/question/\(v.requestId)"
    default: nil
    }
  }

  func sameKind(as other: Self?) -> Bool {
    switch (self, other) {
    case (.working, .working), (.ready, .ready), (.answer, .answer), (.receipt, .receipt),
      (.approval, .approval), (.draft, .draft), (.question, .question),
      (.retryDecision, .retryDecision):
      true
    default:
      false
    }
  }

  func matchesRequest(_ other: Self?) -> Bool {
    guard let binding = requestBinding, let otherBinding = other?.requestBinding else {
      return false
    }
    return binding == otherBinding
  }
}

extension VoiceSession {
  enum Emission {
    case phase(text: String? = nil)
    case level(Double)
    case preview(String)
    case final(text: String, original: String?)
    case error(String)
    case closed
    case playback(String)
    case action(VoiceAction)
    case frame(VoiceFrame? = nil)
  }

  func emit(_ emission: Emission) {
    guard current else { return }
    if command || collapsed {
      let previewText = if case .preview(let text) = emission { text } else { nil as String? }
      let audioLevel = if case .level(let level) = emission { level } else { nil as Double? }
      island.update(self, preview: previewText, level: audioLevel)
    }
    guard case .page = target else { return }
    if case .final = emission, isCall {
      acceptedCallTurn = true
      awaitingResult = true
    }
    host?.send(.voiceEvent(makeEvent(emission)), scope: .document)
  }

  func actionPayload(_ action: VoiceAction) -> VoiceEventEvent.Action {
    seq += 1
    // A new turn may be working while the island still displays an earlier result.
    let run =
      action == .open && collapsed ? island.state?.runId ?? callState?.runId : callState?.runId
    let binding = callState?.requestBinding
    return .init(
      sessionId: id, turnId: turn, seq: seq, action: action, taskId: taskId, runId: run,
      requestId: binding?.requestId, revision: binding?.revision)
  }

  private var capturedSeconds: Int? {
    !isCall && !outputTrial && recorded > 0 ? recorded / rate : nil
  }

  private func makeEvent(_ emission: Emission) -> VoiceEventEvent {
    if case .action(let action) = emission { return .action(actionPayload(action)) }
    seq += 1
    switch emission {
    case .phase(let text):
      return .phase(
        .init(
          sessionId: id, turnId: turn, seq: seq, phase: phase, muted: muted, speaker: speaker,
          collapsed: collapsed, manual: manual, sharing: shared != nil, shareArea: shared?.area,
          capturedSeconds: capturedSeconds, text: text))
    case .level(let level):
      return .level(
        .init(
          sessionId: id, turnId: turn, seq: seq, level: level, capturedSeconds: capturedSeconds))
    case .preview(let text):
      return .preview(
        .init(
          sessionId: id, turnId: turn, seq: seq, phase: phase, text: text,
          capturedSeconds: capturedSeconds))
    case .final(let text, let original):
      return .final(
        .init(
          sessionId: id, turnId: turn, seq: seq, phase: phase, text: text, original: original,
          operationId: operation, review: review, capturedSeconds: capturedSeconds))
    case .error(let text):
      return .error(.init(sessionId: id, turnId: turn, seq: seq, text: text))
    case .closed:
      return .closed(.init(sessionId: id, turnId: turn, seq: seq))
    case .playback(let text):
      return .playback(.init(sessionId: id, turnId: turn, seq: seq, text: text))
    case .frame(let frame):
      return .frame(
        .init(
          sessionId: id, turnId: turn, seq: seq, operationId: operation, sharing: shared != nil,
          shareArea: shared?.area, frame: frame))
    case .action(let action):
      return .action(actionPayload(action))
    }
  }
}
