import AICore
import AppKit

/// The renderer's `pluginSurface.*` calls and the shell's side of plugins' standalone surfaces,
/// which the user-app registry hosts (``UserAppWindows``, decision C36).
extension ShellController {
  /// Tells the shell's pages whenever a surface's window opens or closes, whoever did it. Runs
  /// from ``wireUserApps()``.
  func wirePluginSurfaces() {
    userApps.onSurfaceState = { [weak self] pluginId, surface, open in
      self?.broadcast(.pluginSurfaceState(.init(pluginId: pluginId, surface: surface, open: open)))
    }
  }

  /// `pluginSurface.open`. Not while a capture runs: the window would order in above its
  /// overlays. The call's `context` has no way to a standalone page yet (C36 defines the open
  /// context only for embedded overlays), so the shell does not pass it on.
  func openPluginSurface(
    _ params: PluginSurfaceOpenParams, current: @escaping @MainActor () -> Bool
  )
    async throws(BridgeError)
  {
    guard !isCapturingScreenshot else { throw BridgeError("Finish the screenshot first.") }
    let failed = BridgeError(ShellStrings.shared.text(PluginSurfaceStringKey.openFailed))
    guard params.fromTask != false else { throw failed }
    guard let revision = params.expectedRevision else {
      guard params.fromTask == nil, params.operationId == nil else { throw failed }
      return try await userApps.openPluginSurface(
        pluginId: params.pluginId, surface: params.surface)
    }
    guard current() else { throw failed }
    if let operationId = params.operationId,
      userApps.hasPendingSurfaceOpen(operationId: operationId)
    {
      throw failed
    }
    let fromTask = params.fromTask == true
    let taskId = shownComputerTaskId
    let panelWindow = panelHost.webView.window
    let scope: UserAppWindows.SurfaceOpenScope
    if fromTask {
      guard taskId != nil, panel.isKey, panel.isVisible, panelWindow?.isVisible == true,
        !voice.locked, voice.session?.isCall != true
      else { throw failed }
      scope = .task
    } else {
      guard let call = voice.session, call.isCall, call.current else { throw failed }
      scope = .call(sessionId: call.id)
    }
    let id = UUID()
    let deadline = ContinuousClock.now + .seconds(35)
    let opening = Task {
      try Task.checkCancellation()
      try await self.userApps.openPluginSurface(
        pluginId: params.pluginId, surface: params.surface, expectedRevision: revision,
        canPresent: {
          guard !fromTask || self.panel.isKey else { return false }
          return self.userApps.claimSurfaceOpen(id)
        }
      ) {
        guard current(), !self.isCapturingScreenshot, ContinuousClock.now < deadline else {
          return false
        }
        switch scope {
        case .call(let sessionId):
          return self.voice.session?.id == sessionId && self.voice.session?.current == true
        case .task:
          return !self.voice.locked && self.voice.session?.isCall != true
            && self.shownComputerTaskId == taskId && self.panel.isVisible
            && self.panelHost.webView.window === panelWindow && panelWindow?.isVisible == true
        }
      }
    }
    userApps.registerSurfaceOpen(
      id: id, scope: scope, operationId: params.operationId, document: panelHost.document,
      task: opening)
    var resign: NSObjectProtocol?
    if fromTask {
      // Cancel even a transient focus loss. The synchronous hand-off in canPresent
      // retires this entry immediately before show() transfers the keyboard.
      resign = NotificationCenter.default.addObserver(
        forName: NSWindow.didResignKeyNotification, object: panelWindow, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.userApps.cancelSurfaceOpen(id) }
      }
    }
    let timeout = Task {
      do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
      opening.cancel()
    }
    defer {
      timeout.cancel()
      if let resign { NotificationCenter.default.removeObserver(resign) }
      userApps.removeSurfaceOpen(id)
    }
    do { try await opening.value } catch let error as BridgeError { throw error } catch {
      throw failed
    }
  }
}
