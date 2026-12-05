/// What a native approval confirms, as the service describes it to the shell's own token: an MCP
/// server's launch (``McpLaunchApprovalDetails``) or a plugin's trusted runtime
/// (``PluginTrustDetails``).
public protocol NativeApprovalDetails: Sendable {
  /// The request that approves exactly these details, by the shell.
  associatedtype Approve: Sendable

  /// Opaque; the approve echoes it, and a cancel is remembered against it.
  var fingerprint: String { get }
  /// Whether a dialog is needed, the subject is approved already, or it cannot be approved.
  var approvalState: NativeApprovalState { get }
  /// The approve request for exactly what the dialog showed.
  var approve: Approve { get }
}

public enum NativeApprovalState: Equatable, Sendable {
  case required
  case approved
  /// Nothing the user confirms could approve it (a plugin that may not be trusted).
  case unavailable
}

/// What an approve came to.
public enum NativeApproveOutcome: Equatable, Sendable {
  case approved
  /// What the details describe changed after they were read (409 `approval_changed`).
  case changed

  /// The outcome a refused approve stands for, or nil for a refusal that is an error.
  public static func refusal(status: Int, code: String?) -> Self? {
    status == 409 && code == "approval_changed" ? .changed : nil
  }
}

/// The shell's answer to a page's `approval.request`. The page names a subject (a server id, a
/// plugin id) and nothing else: the gate reads what it would approve from the service with the
/// shell's own token, has the user confirm exactly that, and approves with the fingerprint it
/// showed, so a change in between is refused (`changed`) rather than approved unseen.
///
/// One request runs at a time and none starts while another native dialog is up (`busy`). A
/// Cancel refuses the same subject with the same fingerprint for ``cancelCooldown`` without
/// asking again, against a page that re-asks in a loop.
@MainActor
public final class NativeApprovalGate<Details: NativeApprovalDetails> {
  /// How long a cancelled approval is refused without a dialog (`CANCEL_COOLDOWN_MS`).
  public static var cancelCooldown: Duration { .seconds(30) }

  /// What the user did with the confirmation.
  public enum Answer: Sendable {
    case allow
    case cancel
    /// No dialog showed: another confirmation took the screen first.
    case notShown
  }

  /// The two shell-only routes, bound to the service as it is for one request.
  public struct Service: Sendable {
    /// The details of a subject, or nil for one the service does not know or will not approve
    /// (`unavailable`).
    public let details: @Sendable (_ subject: String) async throws -> Details?
    public let approve: @Sendable (Details.Approve) async throws -> NativeApproveOutcome

    public init(
      details: @escaping @Sendable (_ subject: String) async throws -> Details?,
      approve: @escaping @Sendable (Details.Approve) async throws -> NativeApproveOutcome
    ) {
      self.details = details
      self.approve = approve
    }
  }

  public typealias Result = ApprovalRequestResult

  private let isBusy: @MainActor () -> Bool
  private let confirm: @MainActor (Details) async -> Answer
  private let now: @MainActor () -> ContinuousClock.Instant
  private var pending = false
  /// The approval last cancelled per subject, refused without a dialog until `until`.
  private var cancelled: [String: (fingerprint: String, until: ContinuousClock.Instant)] = [:]

  /// - Parameters:
  ///   - isBusy: whether a native dialog or system panel already holds the screen.
  ///   - confirm: shows the confirmation for these details.
  ///   - now: the clock of the cancel cooldown.
  public init(
    isBusy: @escaping @MainActor () -> Bool,
    confirm: @escaping @MainActor (Details) async -> Answer,
    now: @escaping @MainActor () -> ContinuousClock.Instant
  ) {
    self.isBusy = isBusy
    self.confirm = confirm
    self.now = now
  }

  /// `connect` gives the service's routes, or nil without a service (`unavailable`). A failed
  /// details read or approve throws; the page's call rejects with it.
  public func request(_ subject: String, connect: () async -> Service?) async throws -> Result {
    if pending || isBusy() { return Self.refused(.busy) }
    pending = true
    defer { pending = false }
    guard let service = await connect(), let details = try await service.details(subject) else {
      return Self.refused(.unavailable)
    }
    switch details.approvalState {
    case .approved: return .approved(.init())
    case .unavailable: return Self.refused(.unavailable)
    case .required: break
    }
    let instant = now()
    cancelled = cancelled.filter { $0.value.until > instant }
    if cancelled[subject]?.fingerprint == details.fingerprint { return Self.refused(.cancelled) }
    // The details read awaited; another dialog may have opened meanwhile.
    if isBusy() { return Self.refused(.busy) }
    switch await confirm(details) {
    case .notShown:
      return Self.refused(.busy)
    case .cancel:
      cancelled[subject] = (details.fingerprint, now() + Self.cancelCooldown)
      return Self.refused(.cancelled)
    case .allow:
      cancelled[subject] = nil
      switch try await service.approve(details.approve) {
      case .approved: return .approved(.init())
      case .changed: return Self.refused(.changed)
      }
    }
  }

  private static func refused(_ reason: Result.NotApproved.Reason) -> Result {
    .notApproved(.init(reason: reason))
  }
}
