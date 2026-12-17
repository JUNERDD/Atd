import AICore
import AIRelay
import Foundation

/// One ordered, epoch-bound connection. Outbound frames share a single drain, so finish cannot
/// overtake an audio frame. No connection retries or buffering before the ready frame.
final class VoiceStream {
  struct Reply: Decodable {
    let type: String
    let seq: Int
    let format: String?
    let channels: Int?
    let rate: Int?
    let limitMs: Int?
    let snapshot: String?
    let text: String?
    let original: String?
    let bytes: Int?
    let code: String?
  }

  private let socket: URLSessionWebSocketTask
  private var receiver: Task<Void, Never>?
  private var sender: Task<Void, Never>?
  private var watchdog: Task<Void, Never>?
  private var pending = [URLSessionWebSocketTask.Message]()
  private var buffered = Data()
  private var sent = 0
  private var received = 0
  private var queued = 0
  private var inputBytes = 0
  private var outputBytes = 0
  private var outputFormat: String?
  private var duplex = false
  private var outputTrial = false
  private var outputFailed = false
  /// The service finishes an interrupted reply with done before acknowledging the next
  /// turn. Until that barrier, continue validating bytes but never schedule them locally.
  private enum Phase {
    case opening, receiving, finishing, waiting, speaking, discarding, discardingThenOpening
    case playingTrial, verifyingTrial
    var discardsAudio: Bool { self == .discarding || self == .discardingThenOpening }
  }
  private var phase = Phase.opening
  private var file = false
  private var closed = false
  private(set) var rate = 0
  private(set) var limitMs = 0
  var onReply: (Reply) -> Void = { _ in }
  var onAudio: (Data, String) -> Void = { _, _ in }
  var onFailure: (String?) -> Void = { _ in }

  init(client: ShellClient) { socket = client.voiceSocket() }

  func open(
    _ route: VoiceRoute, profile: VoiceProfile, sessionId: String, turnId: String,
    operationId: String
  ) {
    duplex = route.direction == "duplex" && route.purpose == "call"
    outputTrial =
      route.purpose == "trial" && (route.direction == "output" || route.direction == "duplex")
    socket.resume()
    receiver = Task { [weak self, socket] in
      do {
        while !Task.isCancelled {
          let message = try await socket.receive()
          guard let self, !self.closed else { return }
          try self.read(message)
        }
      } catch { self?.fail() }
    }
    watch(10)
    send(
      "open",
      [
        "version": .number(1), "sessionId": .string(sessionId), "turnId": .string(turnId),
        "operationId": .string(operationId), "epoch": .number(Double(profile.epoch)),
        "direction": .string(route.direction), "purpose": .string(route.purpose),
        "connectionId": .string(profile.connectionId),
        "configRevision": .number(Double(profile.configRevision)),
        "profileId": .string(profile.profileId),
      ])
  }

  func turn(_ id: String, operation: String) {
    guard phase == .waiting || phase == .discarding else { return fail() }
    phase = phase == .discarding ? .discardingThenOpening : .opening
    inputBytes = 0
    buffered.removeAll()
    watch(10)
    send("turn", ["turnId": .string(id), "operationId": .string(operation)])
  }

  func push(_ data: Data) {
    guard phase == .receiving, !closed, data.count.isMultiple(of: 2),
      buffered.count + data.count + inputBytes <= 4 * 1024 * 1024 - 44
    else { return fail() }
    buffered.append(data)
    guard !file else { return }
    let frame = rate / 20 * 2
    while buffered.count >= frame, !closed {
      let bytes = buffered.prefix(frame)
      buffered.removeFirst(frame)
      sendAudio(bytes)
    }
  }

  func finish() {
    guard phase == .receiving else { return }
    phase = .finishing
    if file {
      let wav = VoiceWave.encode(buffered, rate: rate)
      guard !wav.isEmpty else { return fail() }
      for start in stride(from: 0, to: wav.count, by: 65536) {
        sendAudio(wav[start..<min(wav.endIndex, start + 65536)])
      }
    } else if !buffered.isEmpty {
      sendAudio(buffered)
    }
    buffered.removeAll()
    watch(15)
    send("finish", ["bytes": .number(Double(inputBytes))])
  }

  func transform(_ params: VoiceTransformParams) {
    guard phase == .receiving else { return fail() }
    phase = .finishing
    watch(15)
    send(
      "transform",
      [
        "text": .string(params.text), "style": .string(params.style.rawValue),
        "language": .string(params.language),
      ])
  }

  func speakTrialSample() {
    speak("")
  }

  func speak(_ text: String) {
    guard phase == .waiting || (phase == .receiving && inputBytes == 0 && buffered.isEmpty) else {
      return fail()
    }
    phase = .speaking
    outputBytes = 0
    outputFormat = nil
    outputFailed = false
    watch(15)
    send("speak", ["text": .string(text)])
  }

  /// The byte count is authoritative only after done. An early decoder failure
  /// is retained by the session until the stream reaches this barrier.
  func played(success: Bool) {
    guard outputTrial, !closed, phase == .playingTrial else { return }
    phase = .verifyingTrial
    outputFailed = !success
    send("played", ["bytes": .number(Double(outputBytes)), "success": .bool(success)])
  }

  func interrupt(samples: Int) {
    switch phase {
    case .speaking:
      phase = .discarding
      watch(10)
    case .receiving:
      // A control may overtake audio still in our queue but never a control with a
      // sequence number. The socket may already be sending one frame.
      buffered.removeAll()
      pending.removeAll { message in
        guard case .data(let data) = message else { return false }
        queued -= data.count
        return true
      }
      phase = .waiting
    case .waiting: break
    default: return fail()
    }
    send("interrupt", ["playedSamples": .number(Double(min(samples, outputBytes / 2)))])
  }

  func close() {
    closed = true
    watchdog?.cancel()
    receiver?.cancel()
    sender?.cancel()
    socket.cancel(with: .normalClosure, reason: nil)
    pending.removeAll()
    buffered.removeAll()
  }

  private func fail(_ message: String? = nil) {
    guard !closed else { return }
    onFailure(message)
    close()
  }

  private func watch(_ seconds: Int) {
    watchdog?.cancel()
    watchdog = Task { [weak self] in
      try? await Task.sleep(for: .seconds(seconds))
      if !Task.isCancelled { self?.fail(ShellStrings.shared.voice(.timeout)) }
    }
  }

  private func read(_ message: URLSessionWebSocketTask.Message) throws {
    switch message {
    case .data(let data):
      guard phase == .speaking || phase.discardsAudio, !outputFailed,
        !data.isEmpty, data.count <= 65536,
        let format = outputFormat,
        format != "pcm16" || data.count.isMultiple(of: 2),
        data.count + outputBytes <= 16 * 1024 * 1024
      else { return fail() }
      outputBytes += data.count
      if phase.discardsAudio { return }
      watch(15)
      onAudio(data, format)
    case .string(let text):
      let reply = try JSONDecoder().decode(Reply.self, from: Data(text.utf8))
      guard reply.seq == received + 1 else { return fail() }
      received = reply.seq
      switch reply.type {
      case "ready":
        guard phase == .opening, let rate = reply.rate, rate == 0 || (8000...96000).contains(rate),
          reply.channels == 1,
          let limit = reply.limitMs, limit >= 0, let format = reply.format,
          ["pcm16", "wav", "mp3", "text"].contains(format)
        else { return fail() }
        watchdog?.cancel()
        self.rate = rate
        self.limitMs = min(60000, limit)
        file = format == "wav"
        phase = .receiving
      case "preview":
        guard phase == .receiving || phase == .finishing else { return }
        guard reply.snapshot != nil else { return fail() }
      case "final":
        guard phase == .finishing, reply.bytes == inputBytes, reply.text != nil else {
          return fail()
        }
        phase = .waiting
        watchdog?.cancel()
      case "audioStart":
        guard phase == .speaking || phase.discardsAudio, outputFormat == nil, !outputFailed,
          let format = reply.format,
          ["pcm16", "wav", "mp3"].contains(format), let rate = reply.rate,
          format == "pcm16" ? (8000...96000).contains(rate) : rate == 0
        else { return fail() }
        outputFormat = format
        if phase.discardsAudio { return }
        watch(15)
      case "audioFault":
        // This frame retires a single brief. The following done still closes
        // its byte count before the next ready, even if the user interrupted.
        guard duplex, phase == .speaking || phase.discardsAudio, !outputFailed,
          let code = reply.code, ["empty", "partial", "unsupported"].contains(code)
        else { return fail() }
        outputFailed = true
        if phase.discardsAudio { return }
      case "done":
        guard phase == .speaking || phase.discardsAudio, reply.bytes == outputBytes else {
          return fail()
        }
        outputFormat = nil
        if phase == .discardingThenOpening {
          phase = .opening
          return
        }
        let discarded = phase == .discarding
        phase = .waiting
        watchdog?.cancel()
        if discarded { return }
        guard outputBytes > 0 else { return fail() }
        if outputTrial {
          phase = .playingTrial
          watch(30)
        }
      case "verified":
        guard outputTrial, phase == .verifyingTrial, !outputFailed else { return fail() }
        watchdog?.cancel()
      case "fault": return fail(ShellStrings.shared.voice(Self.fault(reply.code)))
      default: return fail()
      }
      onReply(reply)
    @unknown default: fail()
    }
  }

  private static func fault(_ code: String?) -> VoiceStringKey {
    switch code {
    case "permission": .cloudAccess
    case "credential": .cloudKey
    case "model", "region", "entitlement", "unsupported": .cloudModel
    case "network": .network
    case "timeout": .timeout
    case "quota", "rateLimit", "busy": .quota
    case "empty": .empty
    case "partial": .partial
    default: .unavailable
    }
  }

  private func send(_ type: String, _ fields: [String: JSONValue]) {
    sent += 1
    var frame = fields
    frame["seq"] = .number(Double(sent))
    frame["type"] = .string(type)
    guard let data = try? JSONEncoder().encode(frame), data.count <= 256 * 1024 else {
      return fail()
    }
    enqueue(.string(String(decoding: data, as: UTF8.self)))
  }

  private func sendAudio(_ data: Data) {
    guard file || queued + data.count <= rate * 4 else { return fail() }
    inputBytes += data.count
    queued += data.count
    enqueue(.data(data))
  }

  private func enqueue(_ message: URLSessionWebSocketTask.Message) {
    guard !closed else { return }
    pending.append(message)
    guard sender == nil else { return }
    sender = Task { [weak self] in
      guard let self else { return }
      while !self.pending.isEmpty, !self.closed {
        let frame = self.pending.removeFirst()
        do { try await self.socket.send(frame) } catch { return self.fail() }
        if case .data(let data) = frame { self.queued -= data.count }
      }
      self.sender = nil
    }
  }
}
