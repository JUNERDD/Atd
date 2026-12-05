import Foundation

/// The closed vocabulary the computer control frames share, mirrored by hand from
/// `packages/agent-contracts/src/computer-actions.ts`, `-targets.ts` and `-results.ts`. Every
/// wire type in this folder decodes as a closed object (``BridgeCoding/keyed(_:_:)``) with the
/// contract's string patterns, lengths and item counts, so a frame the service would not send is
/// refused here as malformed rather than half-understood.
public enum ComputerWireLimits {
  public static let maxSteps = 12
  public static let maxTextLength = 20000
  public static let maxWaitMs = 30000
  public static let maxUrlLength = 2048
  public static let maxRunBindings = 8
  public static let maxElements = 300
  public static let maxEvidence = 20
  public static let maxStatusIds = 100
  public static let maxProfiles = 4
  public static let maxScreenshotBase64 = 11_184_812
  public static let maxErrorMessage = 2000
  /// `COMPUTER_PROTOCOL`: the computer protocol this host speaks (`computer.hello.host.protocol`).
  /// The service binds a host only when it speaks exactly this version. Protocol 9 keeps protocol
  /// 8's background routes, with refusals and disturbances as facts, and adds the foreground
  /// fallback: in an attended request the service allows (`foregroundAllowed`), a step every
  /// background route refused is done in the foreground instead and reported as such.
  /// Protocol 10 preserves each unavailable target's full error and refusal reason. Protocol 11
  /// adds the person's own Chrome as a browser channel: the ``ComputerEngineID/chrome`` engine,
  /// browser bindings with `channel: 'chrome'`, `prepareAccess` websites that always name their
  /// browser, and the refusal reason ``ComputerRefusalReason/chromeDisconnected``.
  /// Protocol 12 opens the requested Chrome page under a saved website grant and identifies
  /// the paired profile in website access prompts.
  public static let protocolVersion = 12
  /// `COMPUTER_MAX_SURFACES`: surfaces one observation lists.
  public static let maxSurfaces = 16
  /// `COMPUTER_MAX_TEXT_BOXES`: recognized text boxes one observation carries.
  public static let maxTextBoxes = 200
  /// Capability entries one target ref carries.
  public static let maxTargetCapabilities = 16
  /// Items of a `menu` step's path.
  public static let maxMenuPath = 8
  /// Resources one `upload` step sets on a file input.
  public static let maxUploadFiles = 5
  /// Downloads one action result reports.
  public static let maxDownloads = 5
  /// The largest file an `upload` step may set (50 MB).
  public static let maxUploadBytes = 50 * 1024 * 1024
  /// `COMPUTER_MAX_DISTURBANCES`: disturbances one action result lists.
  public static let maxDisturbances = 8
  /// Routes one target capability lists.
  public static let maxCapabilityRoutes = 6
}

/// The contract's string patterns (JSON Schema `pattern`, unanchored as written).
enum ComputerPattern {
  static let identifier = "^[a-zA-Z0-9_-]+$"
  static let refId = "^[A-Za-z0-9_.:-]+$"
  static let actionId =
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
  static let stepId = "^[a-zA-Z0-9_-]+$"
  static let url = "^https?://"
  static let hash = "^[0-9a-f]{64}$"
  static let origin = "^https?://[^/?#\\s]+$"
}

extension KeyedDecodingContainer {
  /// `Identifier`: 1 to 128 of `[a-zA-Z0-9_-]`.
  func identifier(_ key: Key) throws -> String {
    try string(key, minLength: 1, maxLength: 128, pattern: ComputerPattern.identifier)
  }

  /// `ComputerRefIdSchema`: an opaque host-minted id.
  func refId(_ key: Key) throws -> String {
    try string(key, minLength: 1, maxLength: 256, pattern: ComputerPattern.refId)
  }

  func actionId(_ key: Key) throws -> String {
    try string(key, pattern: ComputerPattern.actionId)
  }

  func operationId(_ key: Key) throws -> String {
    try string(key, minLength: 1, maxLength: 128)
  }

  func computerURL(_ key: Key) throws -> String {
    try string(
      key, minLength: 1, maxLength: ComputerWireLimits.maxUrlLength, pattern: ComputerPattern.url)
  }

  func computerHash(_ key: Key) throws -> String {
    try string(key, pattern: ComputerPattern.hash)
  }
}

/// `ComputerEffectSchema`: what a step does to the world. `invoke` is a UI action whose business
/// effect the host cannot know; it always needs approval and never runs unattended.
public enum ComputerEffect: String, Codable, CaseIterable, Sendable {
  case read
  case navigate
  case input
  case click
  case invoke
  case submit

  /// `COMPUTER_BUSINESS_EFFECTS` (`invoke`, `submit`): never retried automatically.
  public var isBusiness: Bool { self == .invoke || self == .submit }

  /// `COMPUTER_EFFECT_RANK`: how far an effect reaches, for ordering the effects of an action.
  public var rank: Int {
    switch self {
    case .read: 0
    case .navigate: 1
    case .input: 2
    case .click: 3
    case .invoke: 4
    case .submit: 5
    }
  }
}

/// `ComputerStepKindSchema`.
public enum ComputerStepKind: String, Codable, CaseIterable, Sendable {
  case navigate
  case fill
  case press
  case scroll
  case wait
  case setValue
  case click
  case key
  case type
  case clear
  case menu
  case drag
  case select
  case upload
}

/// `ComputerDeliverySchema`: how input reached a target, a fact the host reports; neither the
/// model nor a run chooses it.
/// - `background`, the imperceptible contract: the host never moves the person's pointer, never
///   activates, raises or minimizes a window, hands back any key focus it borrows before that
///   input ends, opens no visible menu, and leaves the Space and the clipboard alone.
/// - `foreground`, the fallback of an attended request the service allows
///   (``ExecutionEnvelopeWire/foregroundAllowed``): a click, key, type or drag step every
///   background route refused, for a reason the foreground gets past, has its target app brought
///   forward for that step alone, its input still posted to the target's process (never through
///   the person's pointer or the HID system), and the person's front app and key window put back
///   afterwards.
/// A step with neither is refused (``ComputerErrorCode/noBackgroundRoute``).
public enum ComputerDelivery: String, Codable, CaseIterable, Sendable {
  case background
  case foreground
}

/// `ComputerEngineSchema`: the engines a host drives: `playwright` for managed browser profiles
/// (playwright-core over CDP), `chrome` for the person's own Chrome through Atd for Chrome (the
/// same worker, in the tabs handed to a run; browser bindings on the `chrome` channel), `atd` (the
/// app's own background driver, built in) for native apps. Code that has a binding or a ref reads
/// its engine from it (``TargetBindingWire/engine``, ``TargetRefWire/engine``), never from its
/// kind alone.
public enum ComputerEngineID: String, Codable, CaseIterable, Sendable {
  case playwright
  case chrome
  case atd
}

/// `ComputerTargetKindSchema`. ``engine`` is the kind's default engine
/// (`COMPUTER_ENGINE_FOR_KIND`): a browser binding without a channel runs on a managed profile.
public enum ComputerTargetKind: String, Codable, CaseIterable, Sendable {
  case browser
  case native

  /// The kind's default engine; a binding's own is ``TargetBindingWire/engine``.
  public var engine: ComputerEngineID {
    switch self {
    case .browser: .playwright
    case .native: .atd
    }
  }
}

/// `ComputerErrorCodeSchema` (closed, D3). Decoding also reads the codes protocol 8 retired
/// (``retired``) as their replacements, so a host journal entry written before it still decodes
/// and `status` answers only current codes; nothing encodes a retired code.
public enum ComputerErrorCode: String, Codable, CaseIterable, Sendable {
  case notQualified
  case targetUnavailable
  case targetChanged
  case staleObservation
  case ambiguous
  case notFound
  /// No route reached the step's target: no background route, nor the foreground fallback where
  /// the request allows it; the error's `reason` says which limit.
  case noBackgroundRoute
  case needsPermission
  /// Screen capture was never prepared in Settings; an unattended run never prompts for it.
  case needsConsent
  case locked
  case busy
  /// The person is using the target (it is in front of them and they just typed, clicked or
  /// scrolled), so the host yields.
  case targetInUse
  /// The person is using the keyboard or pointer right now, in any app, so the host sent nothing
  /// under their input, or stopped a foreground step at their first input; the step can be tried
  /// again in a moment.
  case inputInUse
  case cancelled
  case timeout
  case unsupported
  case engineFailed
  case hostUnavailable
  /// A write to a surface while a modal child of it is open.
  case modalBlocked
  /// The action disturbed the person: the guard attributed a disturbance to the agent.
  case disturbed

  /// `RETIRED_COMPUTER_ERROR_CODES`: the codes protocol 8 retired, with the code each reads as.
  public static let retired: [String: ComputerErrorCode] = [
    "needsForeground": .noBackgroundRoute,
    "userTookOver": .targetInUse,
    "paused": .cancelled,
  ]

  public init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    let raw = try container.decode(String.self)
    guard let code = Self(rawValue: raw) ?? Self.retired[raw] else {
      throw DecodingError.dataCorruptedError(
        in: container, debugDescription: "Unknown computer error code \(raw).")
    }
    self = code
  }
}

/// `ComputerErrorSchema`. The message is cut to the contract's 2000 characters on creation, so an
/// engine's long diagnostic can never make the service refuse the whole reply. `reason` names the
/// background limit behind a refusal, when one did.
public struct ComputerErrorWire: Codable, Equatable, Sendable {
  public let code: ComputerErrorCode
  public let message: String
  public let reason: ComputerRefusalReason?

  public init(code: ComputerErrorCode, message: String, reason: ComputerRefusalReason? = nil) {
    self.code = code
    self.message = message.wireClipped(ComputerWireLimits.maxErrorMessage)
    self.reason = reason
  }

  public init(from decoder: any Decoder) throws {
    let container = try BridgeCoding.keyed(decoder, CodingKeys.self)
    code = try container.value(.code, ComputerErrorCode.self)
    message = try container.string(.message, maxLength: ComputerWireLimits.maxErrorMessage)
    reason = try container.optional(.reason) {
      try container.value($0, ComputerRefusalReason.self)
    }
  }

  private enum CodingKeys: String, CodingKey, CaseIterable {
    case code
    case message
    case reason
  }
}

/// `ComputerCancelReasonSchema`.
public enum ComputerCancelReason: String, Codable, CaseIterable, Sendable {
  case stopped
  /// The service's run ended normally; the host ends the run's shares and previews, quits
  /// run-scoped managed browser profiles, and releases per-target preparation such as occlusion
  /// keep-alive.
  case finished
  case timedOut
  case revoked
  case shuttingDown
}

/// `ComputerGrantRefSchema`.
public struct ComputerGrantRefWire: Codable, Equatable, Sendable {
  public let grantId: String
  public let version: Int

  public init(grantId: String, version: Int) {
    self.grantId = grantId
    self.version = version
  }

  public init(from decoder: any Decoder) throws {
    let container = try BridgeCoding.keyed(decoder, CodingKeys.self)
    grantId = try container.identifier(.grantId)
    version = try container.integer(.version, minimum: 1)
  }

  private enum CodingKeys: String, CodingKey, CaseIterable {
    case grantId
    case version
  }
}

/// How the computer frames encode: sorted keys, slashes unescaped, absent optionals omitted
/// (never `null`, which the closed TypeBox objects would refuse).
public enum ComputerWireCoding {
  public static func encode(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
  }

  public static func decode<Value: Decodable>(_ type: Value.Type, from text: String) throws
    -> Value
  {
    try JSONDecoder().decode(type, from: Data(text.utf8))
  }

  /// The contract's timestamps (`toISOString` style), written by the host.
  public static func timestamp(_ date: Date) -> String {
    date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true, timeZone: .gmt))
  }
}

extension String {
  /// The first `limit` Unicode scalars. The contracts bound string length in code points (TypeBox
  /// `maxLength`), so cutting by `prefix` (grapheme clusters) could leave a decomposed or emoji-rich
  /// value longer than the service accepts, and it would reject the whole frame.
  public func wireClipped(_ limit: Int) -> String {
    String(String.UnicodeScalarView(unicodeScalars.prefix(limit)))
  }
}
