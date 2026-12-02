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
      confirm: { details in await Self.confirm(details, with: confirmations) },
      now: { .now })
    trust = PluginTrustGate(
      isBusy: { confirmations.isShowing || systemPanels.isOpen },
      confirm: { details in await Self.confirm(details, with: confirmations) },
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

  /// Cancel is the default and the Escape answer; Allow to Run is drawn as destructive.
  private static func confirm(
    _ details: McpLaunchApprovalDetails, with confirmations: ConfirmationPrompter
  ) async -> McpApprovalGate.Answer {
    let strings = ShellStrings.shared
    let dialog = McpApprovalDialog(details, text: strings.catalog)
    let prompt = ConfirmationPrompt<McpApprovalGate.Answer>(
      title: dialog.title, message: dialog.message,
      buttons: [
        .init(title: strings.text(.cancel), choice: .cancel, isDefault: true, isCancel: true),
        .init(title: strings.text(.mcpApprovalAllow), choice: .allow, isDestructive: true),
      ],
      detail: dialog.detail)
    return await confirmations.ask(prompt) ?? .notShown
  }

  /// Cancel is the default and the Escape answer (T8-A S9); Trust is drawn as destructive.
  private static func confirm(
    _ details: PluginTrustDetails, with confirmations: ConfirmationPrompter
  ) async -> PluginTrustGate.Answer {
    let strings = ShellStrings.shared
    let dialog = PluginTrustDialog(details, text: strings.catalog)
    let prompt = ConfirmationPrompt<PluginTrustGate.Answer>(
      title: dialog.title, message: dialog.message,
      buttons: [
        .init(title: strings.text(.cancel), choice: .cancel, isDefault: true, isCancel: true),
        .init(title: dialog.trust, choice: .allow, isDestructive: true),
      ])
    return await confirmations.ask(prompt) ?? .notShown
  }
}
