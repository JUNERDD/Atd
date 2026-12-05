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
  func openPluginSurface(_ params: PluginSurfaceOpenParams) async throws(BridgeError) {
    guard !isCapturingScreenshot else { throw BridgeError("Finish the screenshot first.") }
    try await userApps.openPluginSurface(pluginId: params.pluginId, surface: params.surface)
  }
}
