import AICore
import OSLog

/// `pluginSurface.*` calls and the `pluginTheme.set` post, extracted from ``ShellBridge``. A
/// plugin's standalone surfaces live in the user-app registry (``UserAppWindows``, decision C36),
/// which also gives every user-app page the active plugin theme's colors.
extension ShellBridge {
  enum PluginSurfaceCall {
    case open(PluginSurfaceOpenParams)
    case cancelOpening(PluginSurfaceCancelOpeningParams)
    case close(PluginSurfaceCloseParams)
  }

  static func handlePluginSurface(
    _ call: PluginSurfaceCall, shell: ShellController, from host: WebViewHost, document: Int
  )
    async throws(BridgeError) -> JSONValue
  {
    let current = { @MainActor in
      host === shell.panelHost && host.document == document && host.isPageReady && !host.isClosed
    }
    switch call {
    case .open(let params):
      try await shell.openPluginSurface(params, current: current)
      return try encode(NativeEmpty())
    case .cancelOpening(let params):
      guard current() else {
        throw BridgeError(ShellStrings.shared.text(PluginSurfaceStringKey.openFailed))
      }
      shell.userApps.cancelSurfaceOpening(operationId: params.operationId, document: document)
      return try encode(NativeEmpty())
    case .close(let params):
      shell.userApps.close(.pluginSurface(params.pluginId, params.surface))
      return try encode(NativeEmpty())
    }
  }

  /// `pluginTheme.set`: the renderer pushes only a theme the service checked, so one that fails
  /// the shell's token checks is not one; the pages then keep the built-in colors.
  static func setPluginTheme(_ post: PluginThemeSetPost, shell: ShellController?) {
    let colors = post.theme.flatMap { PluginThemeColors(light: $0.light, dark: $0.dark) }
    if post.theme != nil, colors == nil {
      Logger(subsystem: "com.junerdd.ai", category: "user-apps").error(
        "Refused a plugin theme with unknown tokens or colors.")
    }
    shell?.userApps.setPluginTheme(colors)
  }
}
