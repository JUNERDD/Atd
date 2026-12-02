/// What trusting a plugin's runtime would allow (`PluginTrustDetailsSchema` in
/// packages/agent-contracts/src/plugin-runtime.ts), as `GET /v1/admin/approvals/plugin-trust/:id`
/// answers it. Trust (plan D6) runs the plugin's code as plain `node`, outside the sandbox, for
/// as long as its code is the code the user trusted.
public struct PluginTrustDetails: Decodable, Equatable, Sendable {
  /// Only `local` and `agent` sources can be trusted; the service answers 400 for any other.
  public enum Source: String, Decodable, Equatable, Sendable {
    case local
    case agent
  }

  public enum State: String, Decodable, Equatable, Sendable {
    case notEligible
    case untrusted
    case trusted
    /// The code changed since the user trusted it; it stays stopped until trusted again.
    case changed
  }

  public let pluginId: String
  public let name: String
  public let version: String?
  public let source: Source
  /// A local source's directory; absent for agent sources.
  public let location: String?
  public let revision: String
  public let entry: String
  /// Opaque; the trust request echoes the one the user was shown.
  public let runtimeContentHash: String
  public let state: State

  public init(
    pluginId: String, name: String, version: String?, source: Source, location: String?,
    revision: String, entry: String, runtimeContentHash: String, state: State
  ) {
    self.pluginId = pluginId
    self.name = name
    self.version = version
    self.source = source
    self.location = location
    self.revision = revision
    self.entry = entry
    self.runtimeContentHash = runtimeContentHash
    self.state = state
  }
}

/// `POST /v1/admin/approvals/plugin-trust` (`PluginTrustRequestSchema`): trusts exactly the code
/// the user was shown. The service refuses a hash that is no longer the installed one with 409.
public struct PluginTrustRequest: Encodable, Equatable, Sendable {
  public let pluginId: String
  public let runtimeContentHash: String
  /// Who confirmed it; always the Swift shell here.
  public let via: String

  /// The request for the details the confirmation showed.
  public init(trusting details: PluginTrustDetails) {
    pluginId = details.pluginId
    runtimeContentHash = details.runtimeContentHash
    via = "shell"
  }
}

/// The native confirmation before a plugin's code runs outside the sandbox (`approval.request`
/// with `{kind: 'pluginTrust', pluginId}`).
public typealias PluginTrustGate = NativeApprovalGate<PluginTrustDetails>

extension PluginTrustDetails: NativeApprovalDetails {
  public var fingerprint: String { runtimeContentHash }

  public var approvalState: NativeApprovalState {
    switch state {
    case .trusted: .approved
    case .untrusted, .changed: .required
    case .notEligible: .unavailable
    }
  }

  public var approve: PluginTrustRequest { PluginTrustRequest(trusting: self) }
}

/// The trust confirmation as text (T8-A S9, decision C14): its title names the plugin, a plugin
/// whose trusted code changed is asked again, and the message says what trust grants, including
/// the privacy permissions macOS attributes to Atd (plan T3.10).
public struct PluginTrustDialog: Equatable, Sendable {
  public let title: String
  public let message: String
  /// The button that trusts; Cancel stays the default.
  public let trust: String

  public init(_ details: PluginTrustDetails, text: ShellText) {
    let name = McpApprovalDialog.inline(details.name)
    let again = details.state == .changed
    title = text(again ? PluginRuntimeStringKey.trustAgainTitle : .trustTitle, name)
    message = text(again ? PluginRuntimeStringKey.trustAgainMessage : .trustMessage)
    trust = text(again ? PluginRuntimeStringKey.trustAgain : .trust)
  }
}
