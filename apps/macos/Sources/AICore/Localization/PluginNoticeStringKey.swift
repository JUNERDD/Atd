/// The native copy of plugin notifications (``SystemNotification/init(_:text:previews:sound:)``
/// for a ``PluginNotice``): the title that names the plugin as the source of its message, and
/// Atd's own wording of a permission a plugin asked for, with the capability modules it names,
/// and of hooks it paused.
public enum PluginNoticeStringKey: String, CaseIterable, ShellCatalogKey {
  /// One argument: the plugin's name.
  case messageTitle = "pluginNotice.message.title"
  /// One argument: the plugin's name.
  case consentTitle = "pluginNotice.consent.title"
  /// One argument: the modules the request names, as a list in the shell's language.
  case consentBody = "pluginNotice.consent.body"
  /// A request that names a module without a label here.
  case consentBodyGeneric = "pluginNotice.consent.bodyGeneric"
  /// One argument: the plugin's name.
  case hooksPausedTitle = "pluginNotice.hooksPaused.title"
  /// Says that Atd paused the plugin's hooks for the rest of the conversation.
  case hooksPausedBody = "pluginNotice.hooksPaused.body"

  case moduleAi = "pluginNotice.module.ai"
  case moduleAgent = "pluginNotice.module.agent"
  case moduleMemory = "pluginNotice.module.memory"
  case moduleWeb = "pluginNotice.module.web"
  case moduleNet = "pluginNotice.module.net"
  case moduleMcp = "pluginNotice.module.mcp"
  case moduleClipboard = "pluginNotice.module.clipboard"
  case moduleSelection = "pluginNotice.module.selection"
  case moduleNotifications = "pluginNotice.module.notifications"

  /// The label of a capability module whose ops need the person's consent (grant or sensitive
  /// tier, `CAPABILITY_MODULES` in packages/agent-contracts); nil for any other module.
  public static func module(_ id: String) -> Self? {
    switch id {
    case "ai": .moduleAi
    case "agent": .moduleAgent
    case "memory": .moduleMemory
    case "web": .moduleWeb
    case "net": .moduleNet
    case "mcp": .moduleMcp
    case "clipboard": .moduleClipboard
    case "selection": .moduleSelection
    case "notifications": .moduleNotifications
    default: nil
    }
  }
}
