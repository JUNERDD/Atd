import AICore

/// App, panel, mini-panel, settings, and onboarding window bridge calls extracted from
/// ``ShellBridge``.
extension ShellBridge {
  enum WindowBridgeCall {
    case appStartup(AppStartupParams)
    case windowShow
    case windowHide
    case windowSetPinned(WindowSetPinnedParams)
    case windowSetPlacement(WindowSetPlacementParams)
    case appState
    case appAbout
    case appSetShowInDock(AppSetShowInDockParams)
    case appSetOpenAtLogin(AppSetOpenAtLoginParams)
    case miniPanelSetShown(MiniPanelSetShownParams)
    case miniPanelSetOpenOn(MiniPanelSetOpenOnParams)
    case miniPanelSetCommands(MiniPanelSetCommandsParams)
    case settingsOpen(SettingsOpenParams)
    case settingsClose
    case onboardingOpen
    case onboardingSettle
    case onboardingClose(OnboardingCloseParams)
    case panelModalSetAvailable(PanelModalSetAvailableParams)
    case commandProgressShow(CommandProgressShowParams)
    case commandProgressHide(CommandProgressHideParams)
  }

  static func handleWindow(
    _ call: WindowBridgeCall, from host: WebViewHost, shell: ShellController
  ) throws(BridgeError) -> JSONValue {
    switch call {
    case .appStartup(let params):
      guard host === shell.panelHost else {
        throw BridgeError("Only the task panel can resolve the launch window.")
      }
      return try encode(shell.presentLaunch(params.state))
    case .windowShow:
      shell.showPanel()
      return try encode(NativeEmpty())
    case .windowHide:
      shell.hidePanel()
      return try encode(NativeEmpty())
    case .windowSetPinned(let params):
      shell.setPinned(params.pinned)
      return try encode(WindowSetPinnedResult(pinned: params.pinned))
    case .windowSetPlacement(let params):
      return try encode(shell.setPanelPlacement(params.placement))
    case .appState:
      return try encode(shell.appState())
    case .appAbout:
      return try encode(shell.updater.about())
    case .appSetShowInDock(let params):
      shell.setShowInDock(params.show)
      return try encode(AppSetShowInDockResult(show: params.show))
    case .appSetOpenAtLogin(let params):
      do {
        let applied = try AppPresence.setOpensAtLogin(params.open)
        return try encode(AppSetOpenAtLoginResult(open: applied))
      } catch let error as BridgeError {
        throw error
      } catch {
        throw BridgeError(message(error, "The login item could not change."))
      }
    case .miniPanelSetShown(let params):
      return try encode(shell.setMiniPanelShown(params.shown))
    case .miniPanelSetOpenOn(let params):
      return try encode(shell.setMiniPanelOpenOn(params.openOn))
    case .miniPanelSetCommands(let params):
      shell.miniPanel.setCommands(params.commands)
      return try encode(NativeEmpty())
    case .settingsOpen(let params):
      shell.openSettings(commandId: params.commandId, section: params.section)
      return try encode(NativeEmpty())
    case .settingsClose:
      shell.closeSettings()
      return try encode(NativeEmpty())
    case .onboardingOpen:
      shell.openOnboarding()
      return try encode(NativeEmpty())
    case .onboardingSettle:
      shell.settleOnboarding()
      return try encode(NativeEmpty())
    case .onboardingClose(let params):
      shell.closeOnboarding(summon: params.summon)
      return try encode(NativeEmpty())
    case .panelModalSetAvailable(let params):
      guard host === shell.panelHost else {
        throw BridgeError("Only the task panel can set panel modals.")
      }
      shell.setPanelModalsAvailable(params.available)
      return try encode(NativeEmpty())
    case .commandProgressShow(let params):
      guard host === shell.panelHost else {
        throw BridgeError("Only the task panel can show command progress.")
      }
      try shell.commandProgress.show(params)
      return try encode(NativeEmpty())
    case .commandProgressHide(let params):
      guard host === shell.panelHost else {
        throw BridgeError("Only the task panel can hide command progress.")
      }
      shell.commandProgress.hide(target: params.target)
      return try encode(NativeEmpty())
    }
  }
}
