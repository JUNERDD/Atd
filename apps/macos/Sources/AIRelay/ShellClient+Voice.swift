import AICore
import Foundation

/// Scope and profile references only. Endpoints, models and credentials belong to the service.
public nonisolated struct VoiceRoute: Encodable, Sendable {
  public let direction: String
  public let purpose: String
  public let connectionId: String?
  public let configRevision: Int?
  public let profileId: String?

  /// Reads voice preferences directly (`purpose: "preferences"`) without resolving a cloud trial.
  public static let preferences = VoiceRoute(purpose: "preferences")

  private init(purpose: String) {
    direction = ""
    self.purpose = purpose
    connectionId = nil
    configRevision = nil
    profileId = nil
  }

  public init(direction: String, trial: VoiceStartParams.Trial? = nil) {
    self.direction = direction
    purpose = trial != nil ? "trial" : (direction == "duplex" ? "call" : "use")
    connectionId = trial?.connectionId
    configRevision = trial?.configRevision
    profileId = trial?.profileId
  }

  private enum CodingKeys: String, CodingKey {
    case direction, purpose, connectionId, configRevision, profileId
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(purpose, forKey: .purpose)
    if !direction.isEmpty { try container.encode(direction, forKey: .direction) }
    try container.encodeIfPresent(connectionId, forKey: .connectionId)
    try container.encodeIfPresent(configRevision, forKey: .configRevision)
    try container.encodeIfPresent(profileId, forKey: .profileId)
  }
}

public nonisolated struct VoiceProfile: Decodable, Sendable {
  public let connectionId: String
  public let configRevision: Int
  public let profileId: String
  public let host: String
  public let model: String
  public let capability: String
  public let shareVocabulary: Bool
  public let consented: Bool
  public let epoch: Int
}

public nonisolated struct VoiceResolution: Decodable, Sendable {
  public let language: String
  public let commandBrief: Bool
  public let feedback: String
  public let selection: String
  public let askSend: String
  public let profile: VoiceProfile?

  public init(from decoder: any Decoder) throws {
    enum Keys: CodingKey { case language, commandBrief, feedback, selection, askSend, system }
    let record = try decoder.container(keyedBy: Keys.self)
    language = try record.decode(String.self, forKey: .language)
    commandBrief = try record.decode(Bool.self, forKey: .commandBrief)
    feedback = try record.decode(String.self, forKey: .feedback)
    selection = try record.decode(String.self, forKey: .selection)
    askSend = try record.decode(String.self, forKey: .askSend)
    let isSystem = try record.decode(Bool.self, forKey: .system)
    profile = isSystem ? nil : try VoiceProfile(from: decoder)
  }
}

private nonisolated struct VoiceCorrectionRequest: Encodable, Sendable {
  let text: String
}

private nonisolated struct VoiceCorrectionResponse: Decodable, Sendable {
  let text: String
  let original: String
}

extension ShellClient {
  public func resolveVoice(_ route: VoiceRoute) async throws -> VoiceResolution {
    let reply = try await send(
      "POST", "/v1/voice/resolve", body: JSONEncoder().encode(route),
      contentType: "application/json", timeout: 10)
    let resolution = try JSONDecoder().decode(VoiceResolution.self, from: reply.data)
    if let profile = resolution.profile {
      guard profile.epoch == endpoint.epoch, !profile.host.isEmpty else {
        throw ShellClientError.invalidResponse
      }
    }
    return resolution
  }

  public func allowVoice(_ route: VoiceRoute, profile: VoiceProfile, operationId: String)
    async throws
  {
    let body: [String: JSONValue] = [
      "direction": .string(route.direction), "purpose": .string(route.purpose),
      "connectionId": .string(profile.connectionId),
      "configRevision": .number(Double(profile.configRevision)),
      "profileId": .string(profile.profileId),
      "operationId": .string(operationId), "allowed": .bool(true), "host": .string(profile.host),
      "shareVocabulary": .bool(profile.shareVocabulary),
    ]
    try await consent(body)
  }

  public func revokeVoice(_ id: String) async throws {
    try await consent(["allowed": .bool(false), "connectionId": .string(id)])
  }

  private func consent(_ body: [String: JSONValue]) async throws {
    let reply = try await send(
      "POST", "/v1/voice/consents", body: JSONEncoder().encode(body),
      contentType: "application/json", timeout: 10)
    guard try JSONDecoder().decode([String: Bool].self, from: reply.data)["ok"] == true else {
      throw ShellClientError.invalidResponse
    }
  }

  public func correctVoice(_ text: String) async throws -> String {
    let reply = try await send(
      "POST", "/v1/voice/correct", body: JSONEncoder().encode(VoiceCorrectionRequest(text: text)),
      contentType: "application/json", timeout: 10)
    return try JSONDecoder().decode(VoiceCorrectionResponse.self, from: reply.data).text
  }

  /// Kept separate from the renderer's text-only virtual socket.
  public func voiceSocket() -> URLSessionWebSocketTask {
    let url = endpoint.streamURL.deletingLastPathComponent().appending(path: "voice/stream")
    var request = URLRequest(url: url, timeoutInterval: 10)
    request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization")
    request.setValue("ai.v1", forHTTPHeaderField: "Sec-WebSocket-Protocol")
    let socket = RelaySession.shared.webSocketTask(with: request)
    socket.maximumMessageSize = 256 * 1024
    return socket
  }
}
