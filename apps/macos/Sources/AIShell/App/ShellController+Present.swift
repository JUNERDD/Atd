import AICore
import OSLog

/// What the service asks the app to present for work that started outside it (`shell.present`,
/// ``ShellPresentRequest``): Settings on a pushed plugin's install review or on a plugin's page,
/// or the native confirmation the page's `approval.request` shows, with the same answers.
extension ShellController: ShellPresenting {
  private static let presentLog = Logger(subsystem: "com.junerdd.ai", category: "shell-present")

  public func present(_ request: ShellPresentRequest) async -> ShellPresentAnswer {
    switch request {
    case .pluginReview(let previewId):
      return .shown(openPluginReview(previewId))
    case .plugin(let pluginId):
      return .shown(openPluginSettings(pluginId))
    case .approval(let params):
      // As for the page (``ShellBridge``): a dialog opened during a capture would run modal
      // beneath the overlays and freeze them.
      guard !isCapturingScreenshot else {
        return .approval(.notApproved(.init(reason: .busy)))
      }
      do {
        return .approval(try await launchApprovals.request(params))
      } catch {
        // The page shows this message; the service's caller learns only that it was unavailable.
        Self.presentLog.error("The confirmation could not be shown: \(error.message)")
        return .approval(.notApproved(.init(reason: .unavailable)))
      }
    }
  }
}
