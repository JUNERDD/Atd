import Foundation

/// The status menu's "Running in Background" section (T8-C E1–E3, decision C24) as text: one row
/// per plugin runtime the service lists, and a reminder when more residents run than the
/// service's threshold. Nil when nothing runs, which hides the section.
public struct BackgroundRuntimesSection: Equatable, Sendable {
  public struct Row: Equatable, Sendable {
    public let pluginId: String
    public let title: String
    /// Its state, with the memory it uses while running.
    public let subtitle: String
    /// Stopped after errors: the submenu offers Start Again instead of Stop and Restart.
    public let failed: Bool
    /// Why a failed runtime stopped, in the service's words on one line.
    public let reason: String?
  }

  /// An item that opens Settings › Extensions, where residents can be turned off.
  public struct Reminder: Equatable, Sendable {
    public let title: String
    public let detail: String
  }

  /// The longest reason the menu shows; the plugin's page shows the whole message.
  static let reasonLimit = 60

  public let header: String
  public let rows: [Row]
  /// When more residents run than the service's threshold.
  public let reminder: Reminder?

  public init?(_ list: PluginRuntimeList, text: ShellText) {
    guard !list.runtimes.isEmpty else { return nil }
    header = text(PluginRuntimeStringKey.menuHeader)
    rows = list.runtimes.map { Self.row($0, text) }
    reminder = list.residentsToReview.map { count in
      Reminder(
        title: text(PluginRuntimeStringKey.menuResidentReminder, count),
        detail: text(PluginRuntimeStringKey.menuResidentReminderDetail))
    }
  }

  private static func row(_ runtime: PluginRuntimeStatus, _ text: ShellText) -> Row {
    let subtitle: String =
      switch (runtime.state, runtime.usage) {
      case (.running, let usage?):
        text(PluginRuntimeStringKey.menuRunningUsage, memory(usage.rssBytes, text.language))
      case (.running, nil): text(PluginRuntimeStringKey.menuRunning)
      case (.starting, _): text(PluginRuntimeStringKey.menuStarting)
      case (.stopping, _): text(PluginRuntimeStringKey.menuStopping)
      case (.stopped, _): text(PluginRuntimeStringKey.menuNotRunning)
      case (.failed, _): text(PluginRuntimeStringKey.menuFailed)
      }
    let failed = runtime.state == .failed
    return Row(
      pluginId: runtime.pluginId, title: McpApprovalDialog.inline(runtime.name),
      subtitle: subtitle, failed: failed,
      reason: failed ? runtime.failure.map { reason($0.message) } : nil)
  }

  /// `84 MB`, as Activity Monitor counts memory, in the shell's language.
  static func memory(_ bytes: Int, _ language: ShellLanguage) -> String {
    Int64(bytes).formatted(
      .byteCount(style: .memory).locale(Locale(identifier: language.rawValue)))
  }

  /// The message's first line, made safe for one line and cut to ``reasonLimit``.
  static func reason(_ message: String) -> String {
    let firstLine = message.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
    let line = McpApprovalDialog.inline(firstLine)
    return line.count > reasonLimit ? line.prefix(reasonLimit - 1) + "…" : line
  }
}
