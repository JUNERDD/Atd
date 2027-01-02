import AICore
import AppKit

extension ShellBridge {
  enum ComputerBridgeCall {
    case listApplications
    case applicationIcon(ComputerApplicationIconParams)
    case previewShow(ComputerPreviewShowParams, document: Int)
    case prepareBrowser(ComputerPrepareBrowserParams)
    case openProfile(ComputerOpenProfileParams)
    case authorizeAutomation(ComputerAuthorizeAutomationParams)
    case acknowledgeUnsettled(ComputerAcknowledgeUnsettledParams)
    case setTyping(ComputerSetTypingParams)
    case setPointerVisible(ComputerSetPointerVisibleParams)
    case prepareApplication(ComputerPrepareApplicationParams)
    case primeCaptureConsent
    case chromeDisconnect(ComputerChromeDisconnectParams)
    case chromeRefresh
    case chromeRevealFolder
    case chromeOpenExtensions
  }

  /// The answer of a computer call that would open a dialog while a capture runs, which would
  /// run modal beneath the overlays and freeze them; nil for every other call.
  static func busyComputerAnswer(_ call: NativeCall) throws(BridgeError) -> JSONValue? {
    switch call {
    case .computerAuthorizeAutomation:
      try encode(ComputerAuthorizeAutomationResult.notApproved(.init(reason: .busy)))
    case .computerPrepareBrowser:
      try encode(ComputerPrepareBrowserResult.notOk(.init(reason: .busy)))
    case .computerPrepareApplication:
      try encode(ComputerPrepareApplicationResult.notOk(.init(reason: .busy)))
    case .computerPrimeCaptureConsent:
      try encode(ComputerPrimeCaptureConsentResult.unavailable(.init()))
    default: nil
    }
  }

  static func handleComputer(
    _ call: ComputerBridgeCall, from host: WebViewHost, shell: ShellController
  ) async throws(BridgeError) -> JSONValue {
    switch call {
    case .listApplications:
      return try encode(await InstalledApplications.list())
    case .applicationIcon(let params):
      return try encode(
        ComputerApplicationIconResult(
          pngBase64: await InstalledApplicationIcon.png(bundleId: params.bundleId)?
            .base64EncodedString())
      )
    case .previewShow(let params, let document):
      return try encode(shell.showComputerPreview(params, from: host, document: document))
    case .prepareBrowser(let params):
      return try encode(await shell.prepareComputerBrowser(params))
    case .openProfile(let params):
      try await shell.openComputerProfile(bindingId: params.bindingId)
      return try encode(NativeEmpty())
    case .authorizeAutomation(let params):
      return try encode(await shell.authorizeComputerAutomation(params))
    case .acknowledgeUnsettled(let params):
      shell.acknowledgeComputerUnsettled(params)
      return try encode(NativeEmpty())
    case .setTyping(let params):
      shell.computer.typing.set(params)
      shell.computer.onStateChange?()
      return try encode(NativeEmpty())
    case .setPointerVisible(let params):
      shell.computer.setPointerVisible(params.visible)
      return try encode(NativeEmpty())
    case .prepareApplication(let params):
      return try encode(await shell.prepareComputerApplication(params))
    case .primeCaptureConsent:
      return try encode(await shell.primeComputerCaptureConsent())
    // Settings › Computer use › Atd for Chrome and the setup modal: the person disconnects a paired
    // profile, refreshes the channel, asks to see the extension folder or opens Chrome's extensions
    // page.
    case .chromeDisconnect(let params):
      await shell.disconnectChrome(installationId: params.installationId)
      return try encode(ComputerChromeDisconnectResult())
    case .chromeRefresh:
      await shell.refreshChrome()
      return try encode(ComputerChromeRefreshResult())
    case .chromeRevealFolder:
      guard shell.revealChromeFolder() else {
        throw BridgeError("The Atd for Chrome folder is not ready.")
      }
      return try encode(ComputerChromeRevealFolderResult())
    case .chromeOpenExtensions:
      guard await ChromeExtensionsPage.open() else {
        throw BridgeError("No Chromium browser could open chrome://extensions.")
      }
      return try encode(ComputerChromeOpenExtensionsResult())
    }
  }
}
