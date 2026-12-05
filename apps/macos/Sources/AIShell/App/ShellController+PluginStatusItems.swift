import AICore
import AppKit

/// Plugins' menu bar items (``PluginStatusItems``) and the bridge call that lists them.
extension ShellController {
  /// A click runs the item's command through the summon flow, as a mini panel row runs its own
  /// (the panel's page gets `shortcut.command`), or opens the plugin's page in Settings when the
  /// item names no command.
  func makePluginStatusItems() -> PluginStatusItems {
    PluginStatusItems { [weak self] entry in
      guard let self else { return }
      if let commandId = entry.commandId {
        summon(.command(CommandLaunch(id: commandId)))
      } else {
        openPluginSettings(entry.id)
      }
    }
  }

  /// `statusItems.set`. Only the panel's page lists the items, since they go with it
  /// (`onDocumentUnload`).
  func setPluginStatusItems(_ params: StatusItemsSetParams, from host: WebViewHost)
    throws(BridgeError)
  {
    guard host === panelHost else {
      throw BridgeError("Only the task panel can set the menu bar items.")
    }
    pluginStatusItems.set(params.items)
  }
}
