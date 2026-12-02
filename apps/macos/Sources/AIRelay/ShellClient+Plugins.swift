import AICore
import Foundation

extension ShellClient {
  /// `GET /v1/plugin-runtimes`: the plugin runtimes that run or stopped after errors, for the
  /// status menu's background section.
  public func pluginRuntimes() async throws -> PluginRuntimeList {
    let response = try await send("GET", "/v1/plugin-runtimes", timeout: 15)
    return try JSONDecoder().decode(PluginRuntimeList.self, from: response.data)
  }

  /// `POST /v1/plugins/:id/runtime/stop`: stops a plugin's runtime until something starts it
  /// again (decision C24).
  public func stopPluginRuntime(_ pluginId: String) async throws {
    _ = try await send("POST", try Self.runtimePath(pluginId, "stop"))
  }

  /// `POST /v1/plugins/:id/runtime/restart`: restarts a plugin's runtime, which also starts one
  /// that stopped after errors.
  public func restartPluginRuntime(_ pluginId: String) async throws {
    _ = try await send("POST", try Self.runtimePath(pluginId, "restart"))
  }

  /// `GET /v1/admin/approvals/plugin-trust/:pluginId`: what trusting the plugin's runtime would
  /// allow. A plugin that may not be trusted (400) or is not installed (404) is nil.
  public func pluginTrustDetails(pluginId: String) async throws -> PluginTrustDetails? {
    guard RuntimeId.isValid(pluginId) else {
      throw ShellClientError.invalidArgument("Not a plugin id.")
    }
    let response: Response
    do {
      response = try await send("GET", "/v1/admin/approvals/plugin-trust/\(pluginId)")
    } catch ShellClientError.http(let status, _, _) where status == 400 || status == 404 {
      return nil
    }
    let details = try JSONDecoder().decode(PluginTrustDetails.self, from: response.data)
    // The dialog names this plugin; an answer about another one is not what was asked.
    guard details.pluginId == pluginId else { throw ShellClientError.invalidResponse }
    return details
  }

  /// `POST /v1/admin/approvals/plugin-trust`: trusts the code the request's hash describes. A
  /// hash that is no longer the installed code's (409 `approval_changed`) is `changed`.
  public func trustPlugin(_ request: PluginTrustRequest) async throws -> NativeApproveOutcome {
    do {
      _ = try await send(
        "POST", "/v1/admin/approvals/plugin-trust", body: try JSONEncoder().encode(request),
        contentType: "application/json")
    } catch ShellClientError.http(let status, let code, let message) {
      guard let outcome = NativeApproveOutcome.refusal(status: status, code: code) else {
        throw ShellClientError.http(status: status, code: code, message: message)
      }
      return outcome
    }
    return .approved
  }

  /// `GET /v1/plugins/:id/surfaces/:surface/host` (R5): how to host a plugin's `window` or
  /// `panel` surface. The service answers 404 for an unknown plugin or surface or an embedded one
  /// and 409 while either is off.
  public func pluginSurfaceHost(pluginId: String, surface: String) async throws
    -> PluginSurfaceHost
  {
    let response = try await send("GET", try Self.surfacePath(pluginId, surface, "host"))
    return try PluginSurfaceHost.decode(response.data, pluginId: pluginId, surface: surface)
  }

  /// `POST /v1/plugins/:id/surfaces/:surface/invoke` (R3) with a `capability` target: a shell
  /// capability op for a standalone surface's page. The route names the caller from the path, so
  /// the broker consents, limits and audits it as that plugin surface. The answer's `value` is
  /// the op's output.
  public func invokePluginSurfaceCapability<Output: Decodable & Sendable>(
    _ op: String, input: some Encodable & Sendable, caller: PluginSurfaceCaller,
    as output: Output.Type
  ) async throws -> Output {
    let request = CapabilityInvoke(
      instance: caller.instance, revision: caller.revision, target: .init(op: op), input: input)
    let response = try await send(
      "POST", try Self.surfacePath(caller.pluginId, caller.surface, "invoke"),
      body: try JSONEncoder().encode(request), contentType: "application/json",
      timeout: Self.surfaceCallIdleTimeout)
    return try JSONDecoder().decode(InvokeAnswer<Output>.self, from: response.data).value
  }

  /// Longer than the longest op's own limit (`files.pick` and `files.save`: 10 minutes, waiting
  /// on the person), so the broker's limit answers first.
  private static let surfaceCallIdleTimeout: TimeInterval = 11 * 60

  private struct CapabilityInvoke<Input: Encodable>: Encodable {
    struct Target: Encodable {
      var kind = "capability"
      let op: String
    }
    let instance: String
    let revision: String
    let target: Target
    let input: Input
  }

  private struct InvokeAnswer<Value: Decodable>: Decodable {
    let value: Value
  }

  private static func surfacePath(_ pluginId: String, _ surface: String, _ action: String) throws
    -> String
  {
    guard RuntimeId.isValid(pluginId), PluginSurfaceOrigin.isSurfaceName(surface) else {
      throw ShellClientError.invalidArgument("Not a plugin surface.")
    }
    return "/v1/plugins/\(pluginId)/surfaces/\(surface)/\(action)"
  }

  private static func runtimePath(_ pluginId: String, _ action: String) throws -> String {
    guard RuntimeId.isValid(pluginId) else {
      throw ShellClientError.invalidArgument("Not a plugin id.")
    }
    return "/v1/plugins/\(pluginId)/runtime/\(action)"
  }
}

extension NativeApprovalGate.Service where Details == PluginTrustDetails {
  /// The trust gate's routes through the shell's own client.
  public init(client: ShellClient) {
    self.init(
      details: { try await client.pluginTrustDetails(pluginId: $0) },
      approve: { try await client.trustPlugin($0) })
  }
}
