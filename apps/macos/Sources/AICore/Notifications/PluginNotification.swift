import Foundation

extension SystemNotification {
  /// The notification that shows a ``PluginNotice``. Its title, worded by Atd from the String
  /// Catalog, always names the plugin, so a plugin cannot pass for Atd or for another app:
  /// - `message`: "Plugin “name”" over the plugin's own title as the subtitle and, while
  ///   `previews` is on, its body, both as the plugin wrote them. Tagged, it is identified by the
  ///   plugin and the tag, so a newer message with the same tag replaces it; otherwise by the
  ///   notice.
  /// - `consentNeeded`: the plugin asks for permission, naming the modules it asks for when each
  ///   has a label here (a generic line otherwise), and where to answer. One per plugin: a newer
  ///   request replaces the earlier one.
  /// - `hooksPaused`: Atd paused the plugin's hooks for the rest of a conversation. One per
  ///   plugin: a newer pause replaces the earlier one.
  ///
  /// A plugin's notifications group by plugin, and a click opens its page in Settings
  /// (``pluginId``). A permission request ranks just below a failed task; a plugin's message and
  /// its paused hooks rank below Atd's own notifications, a finished task's included.
  public init(_ notice: PluginNotice, text: ShellText, previews: Bool, sound: Bool) {
    let name = notice.pluginName
    let identifier: String
    let title: String
    let subtitle: String
    let body: String
    let relevance: Double
    switch notice.kind {
    case .message(let message, let details, let tag):
      identifier =
        tag.map { Self.pluginTagIdentifier(notice.pluginId, tag: $0) }
        ?? "plugin.notice.\(notice.id)"
      title = text(PluginNoticeStringKey.messageTitle, name)
      subtitle = Self.shown(message) ?? ""
      body = previews ? Self.shown(details) ?? "" : ""
      relevance = 0.4
    case .consentNeeded(_, let modules):
      identifier = Self.pluginConsentIdentifier(notice.pluginId)
      title = text(PluginNoticeStringKey.consentTitle, name)
      subtitle = ""
      body = Self.consentBody(modules, text: text)
      relevance = 0.7
    case .hooksPaused:
      identifier = "plugin.hooksPaused.\(notice.pluginId)"
      title = text(PluginNoticeStringKey.hooksPausedTitle, name)
      subtitle = ""
      body = text(PluginNoticeStringKey.hooksPausedBody)
      relevance = 0.4
    }
    self.init(
      identifier: identifier, title: title, subtitle: subtitle, body: body,
      threadIdentifier: "plugin.\(notice.pluginId)", category: .plugin, taskId: nil,
      pluginId: notice.pluginId, request: nil, relevance: relevance, sound: sound)
  }

  /// The one notification a plugin's permission requests share.
  public static func pluginConsentIdentifier(_ pluginId: String) -> String {
    "plugin.consent.\(pluginId)"
  }

  /// The one notification a plugin's messages with `tag` share. A tag has no dots (the contract's
  /// `Identifier`), so no other plugin and tag form the same identifier.
  public static func pluginTagIdentifier(_ pluginId: String, tag: String) -> String {
    "plugin.tag.\(tag).\(pluginId)"
  }

  /// The modules as a list in the shell's language, or the generic line when one of them has no
  /// label: naming only some would understate what the plugin asks for.
  private static func consentBody(_ modules: [String], text: ShellText) -> String {
    let keys = modules.compactMap(PluginNoticeStringKey.module)
    guard keys.count == modules.count else { return text(PluginNoticeStringKey.consentBodyGeneric) }
    var named: [PluginNoticeStringKey] = []
    for key in keys where !named.contains(key) { named.append(key) }
    let list = named.map { text($0) }
      .formatted(.list(type: .and).locale(Locale(identifier: text.language.rawValue)))
    return text(PluginNoticeStringKey.consentBody, list)
  }
}
