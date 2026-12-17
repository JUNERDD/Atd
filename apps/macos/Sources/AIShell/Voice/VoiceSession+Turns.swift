import AICore
import Foundation

extension VoiceSession {
  func wire() {
    input.onFailure = { [weak self] in self?.fail($0) }
    input.onTranscript = { [weak self] text, final in
      guard let self, current else { return }
      if final, phase == .finalizing {
        localFinal(text)
      } else if phase == .listening || phase == .finalizing {
        emit(.preview(text))
      }
    }
    input.onAudio = { [weak self] data, level, active in
      self?.record(data, level: level, active: active)
    }
    input.localFramesRemaining = { [weak self] in
      guard let self, current, visible, phase == .listening || phase == .finalizing else {
        return 0
      }
      return rate * limit / 1000 - recorded
    }
    input.onLocalFrames = { [weak self] count, level in
      guard let self, current, visible, phase == .listening || phase == .finalizing else { return }
      account(count)
      meter(level)
    }
    playback.ended = { [weak self] in self?.outputFinished() }
    playback.failed = { [weak self] in self?.outputFailed() }
    playback.level = { [weak self] level in self?.meter(level) }
  }

  func receive(_ frame: VoiceStream.Reply) {
    guard current, let stream else { return }
    switch frame.type {
    case "ready":
      preparingTurn = false
      let manualTurn = manualStartRequested
      manualStartRequested = false
      // A tap to speak owns this turn, even if the previous reply arrived before ready.
      if manualTurn { deferredBrief = nil }
      if outputTrial {
        set(.speaking)
        return stream.speakTrialSample()
      }
      guard stream.rate > 0, stream.limitMs > 0 else { return fail(.unavailable) }
      rate = stream.rate
      limit = stream.limitMs
      if inputHeld || resumeRequired {
        deferredBrief = nil
        discardInput()
        set(.paused)
      } else if let pending = deferredBrief, !bargeIn {
        deferredBrief = nil
        reply(pending)
      } else if muted {
        discardInput()
        set(.paused)
      } else if bargeIn {
        bargeIn = false
        deferredBrief = nil
        started = true
        append(preroll)
        preroll.removeAll()
        set(.listening)
      } else {
        listen(manualTurn: manualTurn)
      }
    case "preview":
      if phase == .listening || phase == .finalizing, let snapshot = frame.snapshot {
        emit(.preview(snapshot))
      }
    case "final":
      if !isCall && !callTrial { stream.close() }
      guard let text = frame.text else { return fail(.empty) }
      guard phase == .finalizing else { return fail(.unavailable) }
      deliver(text, original: frame.original)
    case "audioFault":
      outputFailed()
    case "audioStart":
      guard phase == .speaking, speaker, let rate = frame.rate else { return }
      do {
        try playback.begin(rate: rate, pcm: frame.format == "pcm16")
      } catch { outputFailed() }
    case "done":
      if !isCall, trial == nil { stream.close() }
      guard phase == .speaking else { return }
      if playbackFailed { return outputFailed() }
      do { try playback.finish() } catch { outputFailed() }
    case "verified":
      close()
    default: fail(.unavailable)
    }
  }

  func listen(manualTurn: Bool = false) {
    guard current, visible, !muted, !inputHeld, !shareInProgress, !resumeRequired else { return }
    if discarded {
      manualStartRequested = manualTurn
      return next()
    }
    if manual, !manualTurn { return set(.paused) }
    startTask?.cancel()
    let expectedTurn = turn
    let captureRate = rate
    let captureCall = isCall
    startTask = Task { [weak self] in
      guard let self else { return }
      do {
        let ready = try await input.start(
          rate: captureRate, call: captureCall, manualTurn: manualTurn)
        guard !Task.isCancelled, current, turn == expectedTurn, visible, !muted, !inputHeld,
          !shareInProgress, !resumeRequired
        else {
          if ready, !closed { input.pause() }
          return
        }
        guard ready else {
          manual = true
          return set(.paused)
        }
        manual = isCall && !input.automatic
        if trial != nil { limit = min(limit, 5000) }
        set(isCall && !manual && !started ? .ready : .listening)
      } catch {
        guard !Task.isCancelled, current, turn == expectedTurn else { return }
        fail(input.interruption ?? .inputFailed)
      }
    }
  }

  private func meter(_ level: Double) {
    guard level.isFinite, lastMeter.duration(to: .now) >= .milliseconds(33) else { return }
    lastMeter = .now
    emit(.level(min(1, max(0, level))))
  }

  private func record(_ data: Data, level: Double, active: Bool) {
    guard current, !muted, visible, !inputHeld, !shareInProgress else { return }
    if phase == .finalizing {
      // Only the sealed tap's reader can reach this phase. Do not let VAD
      // start another turn or re-enter finish while it drains.
      return append(data)
    }
    let ms = max(1, data.count * 500 / rate)
    if isCall && !manual {
      guard [.ready, .listening, .speaking].contains(phase) || bargeIn else { return }
      idle = active ? 0 : idle + ms
      if idle >= 60000 { return pause() }
      if !started {
        // During playback retain only voice-processed samples the device classified as voice.
        // They include the 150 ms needed to prove an interruption, before the new turn is ready.
        if phase == .speaking && !active { preroll.removeAll() } else { preroll.append(data) }
        let maxBytes = bargeIn ? rate * 4 : rate * 3 / 5
        if bargeIn {
          if preroll.count > maxBytes { fail(.timeout) }
          return
        }
        if preroll.count > maxBytes { preroll.removeFirst(preroll.count - maxBytes) }
        voiced = active ? voiced + ms : 0
        guard voiced >= 150 else { return }
        if phase == .speaking { return interrupt(keepVoice: true) }
        started = true
        set(.listening)
        append(preroll)
        preroll.removeAll()
      } else {
        append(data)
      }
      silence = active ? 0 : silence + ms
      if silence >= 800 { return finish() }
    } else {
      guard phase == .listening else { return }
      append(data)
    }
    meter(level)
  }

  private func append(_ data: Data) {
    let maxSamples = rate * limit / 1000
    let count = min(maxSamples - recorded, data.count / 2)
    guard count > 0 else { return }
    stream?.push(data.prefix(count * 2))
    account(count)
  }

  private func account(_ count: Int) {
    let maxSamples = rate * limit / 1000
    let before = recorded
    recorded += count
    if before < maxSamples - rate * 10, recorded >= maxSamples - rate * 10 {
      emit(.phase(text: ShellStrings.shared.voice(.limit)))
    }
    if recorded >= maxSamples {
      review = trial == nil
      if phase != .finalizing { finish() }
    }
  }

  func pause() {
    guard [.listening, .ready].contains(phase) else { return }
    startTask?.cancel()
    startTask = nil
    if isCall, !muted {
      resumeRequired = true
      deferredBrief = nil
    }
    if isCall, muted || (!manual && recorded == 0) { discardInput() } else { input.pause() }
    preroll.removeAll()
    idle = 0
    voiced = 0
    set(.paused)
  }

  func finish() {
    startTask?.cancel()
    startTask = nil
    if phase == .preparing {
      if !isCall { close() }
      return
    }
    guard [.listening, .paused].contains(phase), !muted, !inputHeld else {
      return
    }
    guard !discarded, !shareInProgress else { return }
    if isCall, phase == .paused, recorded == 0 { return }
    preroll.removeAll()
    set(.finalizing)
    deadline?.cancel()
    deadline = Task { [weak self] in
      try? await Task.sleep(for: .seconds(15))
      if !Task.isCancelled { self?.fail(.timeout) }
    }
    input.finish { [weak self, turn] in
      guard let self, current, self.turn == turn, phase == .finalizing else { return }
      guard visible else { return close() }
      guard recorded > 0 else {
        if !isCall { return fail(.empty) }
        deadline?.cancel()
        if inputHeld || muted { discardInput() }
        return set(.paused)
      }
      stream?.finish()
    }
  }

  private func localFinal(_ text: String) {
    guard !delivering else { return }
    delivering = true
    correctionTask?.cancel()
    correctionTask = Task { [weak self] in
      guard let self, current, let client else { return }
      let corrected = try? await client.correctVoice(text)
      guard !Task.isCancelled, current else { return }
      deliver(corrected ?? text, original: text)
    }
  }

  private func deliver(_ text: String, original: String?) {
    deadline?.cancel()
    if let issue = input.interruption { return fail(issue) }
    guard current, visible, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      text.utf16.count <= 100000
    else { return fail(.empty) }
    if command { return island.final(self, text: text) }
    if callTrial {
      // The microphone has drained. Keep the transcript in Settings and ask the
      // same one-shot session for its fixed sample, never a reply to the recording.
      phase = .speaking
      emit(.preview(text))
      stream?.speakTrialSample()
      return
    }
    if let shared { return captureFrame(shared, text: text, original: original) }
    phase = .waiting
    emit(.final(text: text, original: original))
    if !isCall {
      if trial != nil { return close() }
      deadline = Task { [weak self] in
        try? await Task.sleep(for: .seconds(10))
        if !Task.isCancelled { self?.close() }
      }
    }
  }

}
