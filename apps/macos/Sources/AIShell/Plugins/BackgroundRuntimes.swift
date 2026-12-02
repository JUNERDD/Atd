import AICore
import AIRelay
import AppKit
import OSLog

/// The status menu's "Running in Background" section (T8-C E1–E3, decision C24). The service
/// owns plugin runtimes; the shell keeps the last `GET /v1/plugin-runtimes`, read whenever the
/// control stream connects, on every `extensions` invalidation (runtime states and plugin
/// writes announce one) and as the menu opens. A read that fails hides the section: nothing in
/// it can be stopped without the service.
///
/// Each runtime gets a submenu: Stop and Restart while it runs, the reason and Start Again once
/// it stopped after errors, and Show in Settings… for its plugin page. Their writes announce
/// `extensions` too, which reads the list again.
final class BackgroundRuntimes {
  private static let log = Logger(subsystem: "com.junerdd.ai", category: "plugins")

  private let services: ShellServices
  private var list: PluginRuntimeList?
  private var reading: Task<Void, Never>?
  private var readAgain = false

  init(services: ShellServices) {
    self.services = services
  }

  /// Reads the runtimes again, now or right after the read in progress.
  func refresh() {
    guard reading == nil else {
      readAgain = true
      return
    }
    reading = Task { [weak self] in
      await self?.read()
      self?.finishRead()
    }
  }

  private func read() async {
    do {
      list = try await services.client().pluginRuntimes()
    } catch {
      list = nil
      Self.log.error(
        "Could not read the plugin runtimes: \(String(describing: error), privacy: .public)")
    }
  }

  private func finishRead() {
    reading = nil
    guard readAgain else { return }
    readAgain = false
    refresh()
  }

  /// The section for a menu that opens now, ending in a separator, or nothing while no runtime
  /// runs. It shows the last read and starts the next one, so the next opening is current.
  func menuItems(openPlugin: @escaping (String) -> Void, openExtensions: @escaping () -> Void)
    -> [NSMenuItem]
  {
    refresh()
    guard let list, let section = BackgroundRuntimesSection(list, text: ShellStrings.shared.catalog)
    else { return [] }
    var items: [NSMenuItem] = [.sectionHeader(title: section.header)]
    items += section.rows.map { item($0, openPlugin: openPlugin) }
    if let reminder = section.reminder {
      let item = ActionMenuItem(reminder.title, openExtensions)
      item.subtitle = reminder.detail
      items.append(item)
    }
    return items + [.separator()]
  }

  private func item(_ row: BackgroundRuntimesSection.Row, openPlugin: @escaping (String) -> Void)
    -> NSMenuItem
  {
    let item = NSMenuItem(title: row.title, action: nil, keyEquivalent: "")
    item.subtitle = row.subtitle
    let submenu = NSMenu(title: row.title)
    submenu.autoenablesItems = false
    if row.failed {
      item.image = NSImage(
        systemSymbolName: "exclamationmark.triangle", accessibilityDescription: row.subtitle)
      if let reason = row.reason {
        let line = NSMenuItem(title: reason, action: nil, keyEquivalent: "")
        line.isEnabled = false
        submenu.addItem(line)
      }
      submenu.addItem(
        action(.menuStartAgain, row, failure: .restartFailedTitle) {
          try await $0.restartPluginRuntime($1)
        })
    } else {
      submenu.addItem(
        action(.menuStop, row, failure: .stopFailedTitle) { try await $0.stopPluginRuntime($1) })
      submenu.addItem(
        action(.menuRestart, row, failure: .restartFailedTitle) {
          try await $0.restartPluginRuntime($1)
        })
    }
    submenu.addItem(.separator())
    submenu.addItem(
      ActionMenuItem(ShellStrings.shared.text(PluginRuntimeStringKey.menuShowInSettings)) {
        openPlugin(row.pluginId)
      })
    item.submenu = submenu
    return item
  }

  /// An item that runs a runtime route and shows an alert naming the plugin when it fails.
  private func action(
    _ key: PluginRuntimeStringKey, _ row: BackgroundRuntimesSection.Row,
    failure: PluginRuntimeStringKey,
    _ route: @escaping @Sendable (ShellClient, String) async throws -> Void
  ) -> NSMenuItem {
    let services = services
    let pluginId = row.pluginId
    let name = row.title
    return ActionMenuItem(ShellStrings.shared.text(key)) {
      AppMenus.reportFailure(
        { try await route(services.client(), pluginId) },
        title: { ShellStrings.shared.text(failure, name) },
        fallback: { ShellStrings.shared.text(PluginRuntimeStringKey.actionFailedMessage) })
    }
  }
}
