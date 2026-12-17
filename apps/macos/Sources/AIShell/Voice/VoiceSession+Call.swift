import AICore
import Foundation

extension VoiceSession {
  var inputHeld: Bool { callState?.holdsInput == true }

  func update(_ post: VoiceCallPost) {
    guard isCall, current, post.sessionId == id,
      taskId == nil || post.taskId == nil || taskId == post.taskId
    else { return }
    // A failed click can return after the user expanded the call. Only its
    // original approval may unlock, regardless of the current media turn.
    if case .retryDecision = post {
      if callState?.isApproval == true, post.matchesRequest(callState),
        island.approval, post.matchesRequest(island.state)
      {
        island.decisionPending = false
      }
      return
    }
    guard post.turnId == turn else { return }
    if post.isRequest, post.turnId == callState?.turnId, post.sameKind(as: callState),
      post.matchesRequest(callState)
    {
      return
    }
    // Refreshes of a result page must not displace a pending draft or approval.
    if case .answer(let answer) = post, answer.brief == nil, inputHeld { return }
    if let task = post.taskId { taskId = task }
    switch post {
    case .answer, .receipt: lastResult = post
    default: break
    }
    let previous = callState
    callState = post
    if collapsed { island.showCall(self) }
    if case .answer(let answer) = post, answer.brief == nil { return }
    let isReady = if case .ready = post { true } else { false }
    // Both the initial frame and a re-selection belong to the waiting turn.
    // Keep the request visible, but never arm media behind the system picker.
    if shareInProgress {
      if post.holdsInput {
        deferredBrief = nil
        manualStartRequested = false
        if phase == .paused, !discarded { discardInput() }
      } else if post.isWorkingOrReady,
        phase == .waiting || (phase == .paused && previous?.holdsInput == true)
      {
        advanceAfterShare = true
        if isReady { awaitingResult = false }
        if phase == .waiting { shared?.stop() }
      }
      return
    }
    if post.holdsInput {
      deferredBrief = nil
      manualStartRequested = false
      if preparingTurn {
        if bargeIn {
          startTask?.cancel()
          startTask = nil
          input.pause()
          preroll.removeAll()
          bargeIn = false
        }
        return
      }
      if phase == .finalizing {
        review = true
        return
      }
      if phase == .speaking {
        let played = playback.stop()
        stream?.interrupt(samples: played)
        discarded = true
      } else if [.ready, .listening, .paused].contains(phase), !discarded {
        discardInput()
      }
      startTask?.cancel()
      startTask = nil
      input.pause()
      preroll.removeAll()
      set(.paused)
      return
    }
    // The upload has already committed. Do not open another turn until the matching
    // final has returned, even if someone resolves this request in the task window.
    if phase == .finalizing { return }
    let released = previous?.holdsInput == true
    if post.isWorkingOrReady {
      if isReady { awaitingResult = false }
      if !preparingTurn, phase == .waiting || released {
        next()
      }
      return
    }
    guard acceptedCallTurn, awaitingResult || released else {
      if !preparingTurn, released { next() }
      return
    }
    awaitingResult = false
    if collapsed { island.update(self) }
    // A reply may arrive after we have started listening for a correction. Once a user
    // utterance has actually begun, preserve it and show only the visual result.
    if let brief = post.brief, speaker, !spoken, !resumeRequired, !manualStartRequested,
      !brief.isEmpty,
      brief.utf16.count <= 512,
      let key = post.briefKey,
      briefed.insert(key).inserted
    {
      if phase == .preparing || (phase == .paused && discarded) {
        deferredBrief = brief
        if !preparingTurn { next() }
        return
      }
      if phase == .waiting || (phase == .ready && recorded == 0 && voiced == 0)
        || (phase == .paused && manual && recorded == 0) || released
      {
        reply(brief)
        return
      }
    }
    if phase == .waiting || released { next() }
  }

  func reply(_ brief: String) {
    guard current, visible else { return close() }
    guard speaker else { return next() }
    let listening = phase == .ready
    spoken = true
    set(.speaking)
    emit(.playback(brief))
    if !muted, !manual {
      started = false
      voiced = 0
      preroll.removeAll()
      if !listening { armInterruption() }
    }
    if current { stream?.speak(brief) }
  }

  /// Restoring the microphone during a reply must keep that reply playing. Only a
  /// voice-processed input with a live Core Audio detector can interrupt it automatically.
  private func armInterruption() {
    guard visible, !shareInProgress, !inputHeld, !resumeRequired else { return }
    startTask?.cancel()
    let expectedTurn = turn
    let captureRate = rate
    startTask = Task { [weak self] in
      guard let self else { return }
      do {
        let ready = try await input.start(rate: captureRate, call: true)
        guard !Task.isCancelled, current, turn == expectedTurn, phase == .speaking, visible, !muted,
          !shareInProgress, !inputHeld, !resumeRequired
        else {
          if ready { input.pause(keepingOutput: true) }
          return
        }
        manual = !ready
      } catch {
        guard !Task.isCancelled, current, turn == expectedTurn else { return }
        fail(input.interruption ?? .inputFailed)
      }
    }
  }

  func outputFinished() {
    guard current else { return }
    if trial != nil, let stream {
      guard visible, phase == .speaking, !playbackFailed else { return close() }
      playback.stop()
      return stream.played(success: true)
    }
    if isCall { next() } else { close() }
  }

  /// The task already delivered its text. Retire the failing audio generation
  /// through the normal interrupt barrier, without repeating the delivery.
  func outputFailed() {
    guard current, phase == .speaking else { return }
    if trial != nil, let stream {
      guard visible else { return close() }
      playbackFailed = true
      playback.stop()
      return stream.played(success: false)
    }
    guard isCall else { return fail(.unavailable) }
    if let issue = input.interruption { return fail(issue) }
    playbackFailed = true
    control(.speakerOff)
    emit(.phase(text: ShellStrings.shared.voice(.playbackFailed)))
  }

  func interrupt(keepVoice: Bool = false) {
    guard isCall, phase == .speaking else { return }
    let samples = playback.stop()
    stream?.interrupt(samples: samples)
    next(keepVoice: keepVoice)
  }

  func discardInput() {
    startTask?.cancel()
    startTask = nil
    input.pause()
    preroll.removeAll()
    if !discarded { stream?.interrupt(samples: 0) }
    discarded = true
    bargeIn = false
  }

  func next(keepVoice: Bool = false) {
    guard current, !preparingTurn, !shareInProgress else { return }
    correctionTask?.cancel()
    correctionTask = nil
    playback.stop()
    if !keepVoice {
      startTask?.cancel()
      startTask = nil
      input.pause()
      preroll.removeAll()
    }
    bargeIn = keepVoice
    shared?.discard()
    preparingTurn = true
    turn = UUID().uuidString
    operation = UUID().uuidString
    spoken = false
    recorded = 0
    silence = 0
    voiced = 0
    started = false
    idle = 0
    review = false
    discarded = false
    set(.preparing)
    stream?.turn(turn, operation: operation)
  }

  func control(_ action: VoiceControlParams.Action) {
    guard current else { return }
    switch action {
    case .cancel, .end: close()
    case .finish: finish()
    case .pause: pause()
    case .resume:
      guard phase == .paused, !muted, !inputHeld, !shareInProgress, visible else { return }
      resumeRequired = false
      listen(manualTurn: manual)
    case .delivered: if !isCall, phase == .waiting { close() }
    default:
      guard isCall else { return }
      switch action {
      case .interrupt: interrupt()
      case .mute:
        muted = true
        manualStartRequested = false
        if phase == .speaking {
          startTask?.cancel()
          startTask = nil
          input.pause(keepingOutput: true)
          voiced = 0
          preroll.removeAll()
        } else if phase == .preparing && bargeIn {
          bargeIn = false
          startTask?.cancel()
          startTask = nil
          input.pause()
          preroll.removeAll()
        } else if phase == .paused, !discarded {
          discardInput()
        } else {
          pause()
        }
      case .unmute:
        guard muted else { return }
        muted = false
        if phase == .paused { listen() } else if phase == .speaking, !manual { armInterruption() }
      case .speakerOff:
        speaker = false
        deferredBrief = nil
        interrupt()
      case .speakerOn:
        playbackFailed = false
        speaker = true
      case .collapse:
        guard !collapsed else { return }
        collapsed = true
        island.begin(self)
        emit(.action(.collapse))
      case .expand:
        guard owner.shell?.panel.isVisible == true else { return }
        collapsed = false
        island.leave(self)
        emit(.action(.expand))
      case .share: share()
      case .stopSharing:
        shared?.stop()
        if !shareInProgress { shared = nil }
      default: break
      }
      emit(.phase())
    }
  }
}
