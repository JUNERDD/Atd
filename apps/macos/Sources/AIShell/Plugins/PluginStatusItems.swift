import AICore
import AppKit

/// Plugins' menu bar items (decision C31, T8-C E4/E5): one `NSStatusItem` per entry of the
/// panel page's last `statusItems.set`, each showing the plugin's SF Symbol and title. They are
/// separate from the status menu's Running in Background section (``BackgroundRuntimes``): a
/// plugin with an item need not run in the background, and one running there need not have one.
///
/// The page pushes the whole list when it loads and after every `statusItems` invalidation, so
/// an entry missing from a push is removed, and every item goes when the panel's page does
/// (``removeAll()``), since nothing else keeps the list current. An entry already shown keeps
/// its item and is updated in place, so it neither flickers nor moves. New items are made from
/// the end of the list back, because macOS inserts each new status item left of the ones it
/// has, which lines them up in the list's order. Each item's `autosaveName` names its plugin,
/// so a place the person picked with ⌘-drag stays with that plugin.
///
/// A click runs the item's command as a mini panel row does, or opens the plugin's settings
/// page when it names none; an item has no menu. macOS draws the items and the menu bar keeps
/// its own cursor, so they name no ``PointerRole``.
final class PluginStatusItems: NSObject {
  typealias Entry = StatusItemsSetParams.Item

  private let click: (Entry) -> Void
  private var entries: [String: Entry] = [:]
  private var items: [String: NSStatusItem] = [:]

  init(click: @escaping (Entry) -> Void) {
    self.click = click
  }

  /// Shows exactly `list`, in its order. A plugin has one item; a repeated id keeps its first
  /// entry.
  func set(_ list: [Entry]) {
    var seen = Set<String>()
    let list = list.filter { seen.insert($0.id).inserted }
    for (id, item) in items where !seen.contains(id) {
      NSStatusBar.system.removeStatusItem(item)
      items[id] = nil
      entries[id] = nil
    }
    for entry in list.reversed() where entries[entry.id] != entry {
      Self.draw(entry, on: items[entry.id] ?? makeItem(for: entry.id))
      entries[entry.id] = entry
    }
  }

  /// The panel's page went away: no page keeps the list current until the next one pushes it.
  func removeAll() { set([]) }

  private func makeItem(for id: String) -> NSStatusItem {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item.autosaveName = "plugin.\(id)"
    item.button?.identifier = NSUserInterfaceItemIdentifier(id)
    item.button?.target = self
    item.button?.action = #selector(clicked(_:))
    items[id] = item
    return item
  }

  /// The symbol when the system has it, then the title; with neither, the plugin's initial.
  /// The plugin's name is the button's tooltip and accessible name.
  private static func draw(_ entry: Entry, on item: NSStatusItem) {
    guard let button = item.button else { return }
    let image = entry.symbol.flatMap {
      NSImage(systemSymbolName: $0, accessibilityDescription: nil)
    }
    let title = entry.title ?? (image == nil ? initial(of: entry) : nil)
    button.image = image
    button.title = title ?? ""
    button.imagePosition = image == nil ? .noImage : title == nil ? .imageOnly : .imageLeading
    button.toolTip = entry.label
    button.setAccessibilityLabel(entry.label)
  }

  /// The first letter of the plugin's name, else of its id (never empty under the contract).
  private static func initial(of entry: Entry) -> String {
    let letter = entry.label.first { !$0.isWhitespace } ?? entry.id.first
    return letter.map { String($0).localizedUppercase } ?? ""
  }

  @objc private func clicked(_ sender: NSStatusBarButton) {
    guard let id = sender.identifier?.rawValue, let entry = entries[id] else { return }
    click(entry)
  }
}
