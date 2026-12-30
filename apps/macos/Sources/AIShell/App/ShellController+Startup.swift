import AICore

extension ShellController {
  /// Connects control stream lifecycle and invalidation listeners before `control.start()`.
  func wireControlStream() {
    control.onConnectionState = { [weak self] state in
      self?.refreshStatus()
      self?.computerConnectionChanged(state)
      if state == .disconnected {
        self?.services.telemetry.serviceDidDisconnect()
        _ = try? self?.presentLaunch(.unavailable)
      }
      if state == .connected {
        self?.attachments.serviceDidConnect()
        self?.widgets.serviceDidConnect()
        self?.notifications?.pull()
        self?.services.telemetry.serviceDidConnect()
      }
    }
    control.onStatus = { [weak self] _ in
      self?.refreshStatus()
      self?.taskActivity.refresh()
    }
    control.invalidations.onExtensions = { [weak self] in self?.backgroundRuntimes.refresh() }
    control.invalidations.onSettings = { [weak self] in
      self?.services.telemetry.settingsInvalidated()
    }
  }

  /// Only the panel's loaded settings resolve the first window. The resident, transparent
  /// panel continues loading normally while the user waits for the guide or the task panel.
  func presentLaunch(_ state: AppStartupParams.State) throws(BridgeError) -> AppStartupResult {
    if state == .onboarding, isCapturingScreenshot {
      throw BridgeError("Finish the screenshot first.")
    }
    switch launchPresentation.resolve(state) {
    case .onboarding:
      openOnboarding()
      return AppStartupResult(onboardingShown: true)
    case .panel:
      // The hidden page can focus its composer before settings arrive. A toggle would hide
      // that key panel again; launch explicitly shows it. An already open guide stays in front.
      if !panel.isVisible, onboarding.host == nil {
        panel.placeForSummon()
        showPanel()
      }
    case nil:
      break
    }
    return AppStartupResult(onboardingShown: false)
  }
}
