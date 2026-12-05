/// What a plugin, or Atd about a plugin, wants the person to hear (`PluginNoticeSchema` in
/// packages/agent-contracts/src/plugin-notices.ts): the plugin's own message
/// (`notifications.show`), a permission it asked for while no window could ask, or its hooks that
/// Atd paused for a conversation. The shell decides from its preferences whether to post a
/// notification and acknowledges every notice it read (``PluginNoticeFeed``). The plugin's name and
/// its message are user and runtime data, shown as they are and never translated; a permission
/// request and paused hooks are worded by the shell alone.
public struct PluginNotice: Decodable, Equatable, Identifiable, Sendable {
  public enum Kind: Equatable, Sendable {
    /// The plugin's message. `body` shows only while message previews are on; a newer message of
    /// the plugin with the same `tag` replaces this one.
    case message(title: String, body: String?, tag: String?)
    /// A permission the plugin asked for while no window could ask: the pending consent request
    /// its page in Settings answers, and the capability modules the request covers.
    case consentNeeded(requestId: String, modules: [String])
    /// Atd paused the plugin's hooks for the rest of a conversation because they kept answering
    /// too late. A newer one for the same plugin replaces this one.
    case hooksPaused
  }

  /// The most notices the service keeps pending (`MAX_PLUGIN_NOTICES`), so one read and one
  /// acknowledgement always cover them all.
  public static let maxPending = 50
  /// The most capability modules one permission request names.
  public static let maxModules = 16

  public let id: String
  /// The plugin the notice is about, as the service identified it; never the plugin's own input.
  public let pluginId: String
  /// The plugin's name when the notice was made, which the notification shows as its source.
  public let pluginName: String
  public let kind: Kind
  public let createdAt: String

  public init(id: String, pluginId: String, pluginName: String, kind: Kind, createdAt: String) {
    self.id = id
    self.pluginId = pluginId
    self.pluginName = pluginName
    self.kind = kind
    self.createdAt = createdAt
  }

  /// Each kind is a closed object of its own: a member only another kind declares is refused,
  /// as is a kind this build does not know.
  public init(from decoder: any Decoder) throws {
    let container = try BridgeCoding.keyed(decoder, CodingKeys.self)
    id = try container.string(.id, minLength: 1, maxLength: 128, pattern: Self.identifier)
    pluginId = try container.string(.pluginId, minLength: 1, maxLength: 128)
    pluginName = try container.string(.pluginName, minLength: 1, maxLength: 120)
    createdAt = try container.string(.createdAt)
    switch try container.decode(String.self, forKey: .kind) {
    case "message":
      try Self.refuse([.requestId, .modules], in: container)
      kind = .message(
        title: try container.string(.title, minLength: 1, maxLength: 256),
        body: try container.optional(.body) { try container.string($0, maxLength: 2000) },
        tag: try container.optional(.tag) {
          try container.string($0, minLength: 1, maxLength: 128, pattern: Self.identifier)
        })
    case "consentNeeded":
      try Self.refuse([.title, .body, .tag], in: container)
      kind = .consentNeeded(
        requestId: try container.string(
          .requestId, minLength: 1, maxLength: 128, pattern: Self.identifier),
        modules: try Self.modules(container))
    case "hooksPaused":
      try Self.refuse([.title, .body, .tag, .requestId, .modules], in: container)
      kind = .hooksPaused
    case let other:
      throw DecodingError.dataCorruptedError(
        forKey: .kind, in: container,
        debugDescription: "kind must be message, consentNeeded or hooksPaused, not \(other).")
    }
  }

  /// At least one and at most ``maxModules`` module ids of 1 to 64 characters each.
  private static func modules(_ container: KeyedDecodingContainer<CodingKeys>) throws -> [String] {
    let modules = try container.array(.modules, of: String.self, minItems: 1, maxItems: maxModules)
    guard modules.allSatisfy({ (1...64).contains($0.unicodeScalars.count) }) else {
      throw DecodingError.dataCorruptedError(
        forKey: .modules, in: container,
        debugDescription: "modules must have 1 to 64 characters each.")
    }
    return modules
  }

  /// A member the other kind declares (`additionalProperties: false` on each kind).
  private static func refuse(_ keys: [CodingKeys], in container: KeyedDecodingContainer<CodingKeys>)
    throws
  {
    guard let key = keys.first(where: container.contains) else { return }
    throw DecodingError.dataCorruptedError(
      forKey: key, in: container, debugDescription: "Unexpected member \(key.stringValue).")
  }

  /// The contract's `Identifier`.
  private static let identifier = "^[a-zA-Z0-9_-]+$"

  /// The members of both kinds.
  private enum CodingKeys: String, CodingKey, CaseIterable {
    case id
    case kind
    case pluginId
    case pluginName
    case createdAt
    case title
    case body
    case tag
    case requestId
    case modules
  }
}

/// `GET /v1/plugin-notices` (`PluginNoticesResponseSchema`): the notices nobody has acknowledged
/// yet, oldest first.
public struct PluginNoticesResponse: Decodable, Equatable, Sendable {
  public let notices: [PluginNotice]

  public init(from decoder: any Decoder) throws {
    let container = try BridgeCoding.keyed(decoder, CodingKeys.self)
    notices = try container.array(
      .notices, of: PluginNotice.self, maxItems: PluginNotice.maxPending)
  }

  private enum CodingKeys: String, CodingKey, CaseIterable {
    case notices
  }
}
