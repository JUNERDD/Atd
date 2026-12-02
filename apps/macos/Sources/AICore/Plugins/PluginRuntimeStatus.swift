/// `GET /v1/plugin-runtimes` (`PluginRuntimeListResponseSchema` in
/// packages/agent-contracts/src/plugin-runtime.ts): every plugin runtime that runs or stopped
/// after errors, with the fields the status menu reads.
public struct PluginRuntimeList: Decodable, Equatable, Sendable {
  public let runtimes: [PluginRuntimeStatus]
  /// More running residents than this remind the user of them (plan D16).
  public let residentReminderAt: Int

  public init(runtimes: [PluginRuntimeStatus], residentReminderAt: Int) {
    self.runtimes = runtimes
    self.residentReminderAt = residentReminderAt
  }

  /// Running residents, when more of them run than ``residentReminderAt``; nil otherwise.
  public var residentsToReview: Int? {
    let residents = runtimes.filter { $0.resident && $0.state == .running }.count
    return residents > residentReminderAt ? residents : nil
  }
}

/// One plugin's runtime (`PluginRuntimeStatusSchema`). The id is checked as a ``RuntimeId``,
/// since the shell builds route paths and settings links from it.
public struct PluginRuntimeStatus: Decodable, Equatable, Sendable {
  public enum State: String, Decodable, Equatable, Sendable {
    case stopped
    case starting
    case running
    case stopping
    /// Stopped after repeated failures until restarted or changed.
    case failed
  }

  /// The last sample of the newest process.
  public struct Usage: Decodable, Equatable, Sendable {
    public let rssBytes: Int
    public let cpuPercent: Double

    public init(rssBytes: Int, cpuPercent: Double) {
      self.rssBytes = rssBytes
      self.cpuPercent = cpuPercent
    }
  }

  /// Why it last stopped against its will, in the service's words (not localized).
  public struct Failure: Decodable, Equatable, Sendable {
    public let code: String
    public let message: String

    public init(code: String, message: String) {
      self.code = code
      self.message = message
    }
  }

  public let pluginId: String
  /// The plugin's display name.
  public let name: String
  public let state: State
  /// Kept running while the service runs (`runtime.resident`, granted).
  public let resident: Bool
  public let usage: Usage?
  public let failure: Failure?

  public init(
    pluginId: String, name: String, state: State, resident: Bool, usage: Usage?, failure: Failure?
  ) {
    self.pluginId = pluginId
    self.name = name
    self.state = state
    self.resident = resident
    self.usage = usage
    self.failure = failure
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    pluginId = try container.decode(String.self, forKey: .pluginId)
    guard RuntimeId.isValid(pluginId) else {
      throw DecodingError.dataCorruptedError(
        forKey: .pluginId, in: container, debugDescription: "Not a runtime id.")
    }
    name = try container.decode(String.self, forKey: .name)
    state = try container.decode(State.self, forKey: .state)
    resident = try container.decode(Bool.self, forKey: .resident)
    usage = try container.decodeIfPresent(Usage.self, forKey: .usage)
    failure = try container.decodeIfPresent(Failure.self, forKey: .failure)
  }

  private enum CodingKeys: String, CodingKey {
    case pluginId
    case name
    case state
    case resident
    case usage
    case failure
  }
}
