import AICore
import AIRelay
import AppKit

/// `approval.request`: the native confirmation before an MCP server may launch, or before a
/// plugin's code runs trusted, outside the sandbox. The decisions (busy, cooldown, fingerprint,
/// `changed`) are ``NativeApprovalGate``'s and the copy is ``McpApprovalDialog``'s or
/// ``PluginTrustDialog``'s; this puts them in a warning alert through the shared
/// ``ConfirmationPrompter``, so it never stacks on another confirmation.
final class LaunchApprovals {
  private let services: ShellServices
  private let mcp: McpApprovalGate
  private let trust: PluginTrustGate

  init(services: ShellServices, confirmations: ConfirmationPrompter, systemPanels: SystemPanels) {
    self.services = services
    mcp = McpApprovalGate(
      isBusy: { confirmations.isShowing || systemPanels.isOpen },
      confirm: { details in
        await Self.ask(Self.prompt(details), with: confirmations, telemetry: services.telemetry)
      },
      now: { .now })
    trust = PluginTrustGate(
      isBusy: { confirmations.isShowing || systemPanels.isOpen },
      confirm: { details in
        await Self.ask(Self.prompt(details), with: confirmations, telemetry: services.telemetry)
      },
      now: { .now })
  }

  /// Only the subject's id comes from the page; what the dialog shows and approves is the
  /// service's.
  func request(_ params: ApprovalRequestParams) async throws(BridgeError) -> ApprovalRequestResult {
    let services = services
    do {
      switch params {
      case .mcpServer(let server):
        return try await mcp.request(serverId: server.serverId) {
          guard let client = try? await services.client() else { return nil }
          return McpApprovalGate.Service(client: client)
        }
      case .pluginTrust(let plugin):
        return try await trust.request(plugin.pluginId) {
          guard let client = try? await services.client() else { return nil }
          return PluginTrustGate.Service(client: client)
        }
      }
    } catch {
      let fallback =
        switch params {
        case .mcpServer: "The launch could not be approved."
        case .pluginTrust: "The plugin could not be trusted."
        }
      throw BridgeError(ShellBridge.message(error, fallback))
    }
  }

  /// Count only explicit answers, excluding gates that were already granted or on cooldown.
  private static func ask<Details>(
    _ prompt: ConfirmationPrompt<NativeApprovalGate<Details>.Answer>,
    with confirmations: ConfirmationPrompter, telemetry: ShellTelemetryReporter
  ) async -> NativeApprovalGate<Details>.Answer {
    let observe = telemetry.advanced()
    guard let answer = await confirmations.ask(prompt) else { return .notShown }
    switch answer {
    case .allow: observe?(.approval(.approved))
    case .cancel: observe?(.approval(.denied))
    case .notShown: break
    }
    return answer
  }

  /// Cancel is the default and the Escape answer; Allow to Run is drawn as destructive.
  private static func prompt(_ details: McpLaunchApprovalDetails)
    -> ConfirmationPrompt<McpApprovalGate.Answer>
  {
    let strings = ShellStrings.shared
    let dialog = McpApprovalDialog(details, text: strings.catalog)
    return ConfirmationPrompt<McpApprovalGate.Answer>(
      title: dialog.title, message: dialog.message,
      buttons: [
        .init(title: strings.text(.cancel), choice: .cancel, isDefault: true, isCancel: true),
        .init(title: strings.text(.mcpApprovalAllow), choice: .allow, isDestructive: true),
      ],
      detail: dialog.detail)
  }

  /// Cancel is the default and the Escape answer (T8-A S9); Trust is drawn as destructive.
  private static func prompt(_ details: PluginTrustDetails)
    -> ConfirmationPrompt<PluginTrustGate.Answer>
  {
    let strings = ShellStrings.shared
    let dialog = PluginTrustDialog(details, text: strings.catalog)
    return ConfirmationPrompt<PluginTrustGate.Answer>(
      title: dialog.title, message: dialog.message,
      buttons: [
        .init(title: strings.text(.cancel), choice: .cancel, isDefault: true, isCancel: true),
        .init(title: dialog.trust, choice: .allow, isDestructive: true),
      ])
  }
}
