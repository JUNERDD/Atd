/// The shell's copy for plugins' standalone surfaces (decision C36): why `pluginSurface.open`
/// failed, which the renderer shows where the person asked for the window.
public enum PluginSurfaceStringKey: String, CaseIterable, ShellCatalogKey {
  case openFailed = "pluginSurface.open.failed"
  /// The service no longer has the plugin or the surface, or the surface is not a window or panel.
  case openMissing = "pluginSurface.open.missing"
  /// The plugin or the surface is switched off or blocked.
  case openOff = "pluginSurface.open.off"
}
