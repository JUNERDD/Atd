import Foundation

/// `shell.present` (agent-contracts `shell-present.ts`): interface the service asks the shell to
/// present for work that started outside the app (`atd plugin push`, `agent-service approve`).
/// The service sends it only to the connection that declared shell modules, the shell's own
/// control stream; the relay never forwards a page's frames of this kind
/// (``UpstreamFrameFilter``). Each request gets one `shell.presented` answer, on the connection it
/// came on.
public enum ShellPresentRequest: Equatable, Sendable {
  /// Settings on the install review of a preview the service made
  /// (`GET /v1/plugin-previews/:previewId`); nothing installs until the person confirms there.
  case pluginReview(previewId: String)
  /// Settings on an installed plugin's page.
  case plugin(pluginId: String)
  /// The native confirmation the bridge's `approval.request` shows, with its subject and answer.
  case approval(ApprovalRequestParams)
}

/// The one answer to a ``ShellPresentRequest``.
public enum ShellPresentAnswer: Equatable, Sendable {
  /// `pluginReview` and `plugin`: whether Settings opened on it or came forward.
  case shown(Bool)
  /// A confirmation's decision, as `approval.request` answers it.
  case approval(ApprovalRequestResult)

  /// The answer that refuses a request of wire `kind` without presenting it; nil for a kind this
  /// build does not know, which the service's time limit answers instead.
  static func refusal(kind: String) -> ShellPresentAnswer? {
    switch kind {
    case "pluginReview", "plugin": .shown(false)
    case "mcpServer", "pluginTrust": .approval(.notApproved(.init(reason: .unavailable)))
    default: nil
    }
  }
}

/// Presents what the service asks, on the main actor; the control stream sends the answer.
@MainActor
public protocol ShellPresenting: AnyObject {
  func present(_ request: ShellPresentRequest) async -> ShellPresentAnswer
}

/// Reading `shell.present` and writing its answer, `shell.presented`.
public enum ShellPresentFrames {
  /// `shell.presented`: the answer to request `id`.
  public static func presented(id: String, _ answer: ShellPresentAnswer) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    // Strings and booleans only, which always encode.
    let data =
      switch answer {
      case .shown(let shown): try! encoder.encode(Presented(id: id, result: Shown(shown: shown)))
      case .approval(let result): try! encoder.encode(Presented(id: id, result: result))
      }
    return String(decoding: data, as: UTF8.self)
  }

  /// The request; or, when its kind is known but this build cannot read it (an id the bridge's
  /// `approval.request` would refuse), its refusal, so the caller is not left waiting for the time
  /// limit. Nil for a frame without a valid id or of an unknown kind.
  static func decode(_ data: Data) -> ControlFrame? {
    let decoder = JSONDecoder()
    if let frame = try? decoder.decode(Frame<ShellPresentRequest>.self, from: data) {
      return .shellPresent(id: frame.id, request: frame.request)
    }
    guard let frame = try? decoder.decode(Frame<Kind>.self, from: data),
      let refusal = ShellPresentAnswer.refusal(kind: frame.request.kind)
    else { return nil }
    return .shellPresentUnreadable(id: frame.id, refusal: refusal)
  }

  private struct Frame<Request: Decodable>: Decodable {
    let id: String
    let request: Request

    init(from decoder: any Decoder) throws {
      let container = try BridgeCoding.keyed(decoder, CodingKeys.self)
      try container.literal(.type, "shell.present")
      // agent-contracts `Identifier`.
      id = try container.string(.id, minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9_-]+$")
      request = try container.value(.request, Request.self)
    }

    private enum CodingKeys: String, CodingKey, CaseIterable {
      case type
      case id
      case request
    }
  }

  private struct Kind: Decodable { let kind: String }

  private struct Presented<Result: Encodable>: Encodable {
    var type = "shell.presented"
    let id: String
    let result: Result
  }

  private struct Shown: Encodable { let shown: Bool }
}

extension ShellPresentRequest: Decodable {
  public init(from decoder: any Decoder) throws {
    switch try decoder.container(keyedBy: Member.self).decode(String.self, forKey: .kind) {
    case "pluginReview": self = .pluginReview(previewId: try Review(from: decoder).previewId)
    case "plugin": self = .plugin(pluginId: try Plugin(from: decoder).pluginId)
    case "mcpServer", "pluginTrust": self = .approval(try ApprovalRequestParams(from: decoder))
    default:
      throw DecodingError.dataCorrupted(
        .init(codingPath: decoder.codingPath, debugDescription: "Unknown request kind."))
    }
  }

  private enum Member: String, CodingKey { case kind }

  /// agent-contracts `PluginPreviewIdSchema`.
  private struct Review: Decodable {
    let previewId: String

    init(from decoder: any Decoder) throws {
      let container = try BridgeCoding.keyed(decoder, CodingKeys.self)
      try container.literal(.kind, "pluginReview")
      previewId = try container.string(.previewId, pattern: "^[A-Za-z0-9-]{1,64}$")
    }

    private enum CodingKeys: String, CodingKey, CaseIterable {
      case kind
      case previewId
    }
  }

  /// agent-contracts `PluginIdSchema`.
  private struct Plugin: Decodable {
    let pluginId: String

    init(from decoder: any Decoder) throws {
      let container = try BridgeCoding.keyed(decoder, CodingKeys.self)
      try container.literal(.kind, "plugin")
      pluginId = try container.string(.pluginId, minLength: 1, maxLength: 128)
    }

    private enum CodingKeys: String, CodingKey, CaseIterable {
      case kind
      case pluginId
    }
  }
}
