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
