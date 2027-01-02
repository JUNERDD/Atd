import AICore
import AppKit
import UniformTypeIdentifiers

/// Open and save panels. While one is open the panel floats no higher than normal windows
/// (so the system panel is never hidden behind it) and summons are ignored. A panel holds the
/// interactive screen (``DeviceArbiter``) while it is open, so it does not open over a capture
/// session or a write in progress, and background writes stay out meanwhile.
final class SystemPanels {
  var isOpen = false {
    didSet { if isOpen != oldValue { onChange?(isOpen) } }
  }
  /// Told when a panel opens and when it closes; the mini panel leaves the screen meanwhile.
  var onChange: ((_ open: Bool) -> Void)?
  var emergencySaveURLOverrideForTesting: ((String) async throws -> URL?)?
  let lowerPanel: () -> Void
  let restorePanel: () -> Void
  let arbiter: DeviceArbiter

  init(
    lowerPanel: @escaping () -> Void, restorePanel: @escaping () -> Void,
    arbiter: DeviceArbiter
  ) {
    self.lowerPanel = lowerPanel
    self.restorePanel = restorePanel
    self.arbiter = arbiter
  }

  /// Files of `types` (any file when empty) for `files.pick` and `files.import`
  /// (``ShellModules``); nil when cancelled or another system panel is open.
  func chooseFiles(types: [UTType], multiple: Bool, message: String) async -> [URL]? {
    let panel = NSOpenPanel()
    panel.message = message
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = multiple
    if !types.isEmpty { panel.allowedContentTypes = types }
    return await run(panel) ? panel.urls : nil
  }

  /// A location hint for a single file does not grant access to its directory.
  /// Never resolve an alias in the pasteboard URL.
  func chooseClipboardFile(_ expected: URL) async -> URL? {
    let panel = NSOpenPanel()
    let name = expected.lastPathComponent.components(separatedBy: .newlines).joined(separator: " ")
    panel.message = ShellStrings.shared.text(ClipboardStringKey.chooseOriginal, name)
    panel.prompt = ShellStrings.shared.text(ClipboardStringKey.preview)
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.canCreateDirectories = false
    panel.allowsMultipleSelection = false
    panel.resolvesAliases = false
    // Let the system picker navigate to local app containers, but never direct it
    // to a network volume or a location relative to an untrusted parent component.
    let home = FileManager.default.homeDirectoryForCurrentUser.path + "/"
    if expected.path.hasPrefix(home), !expected.pathComponents.contains("..") {
      panel.directoryURL = expected.deletingLastPathComponent()
    }
    return await run(panel) ? panel.url : nil
  }

  /// The caller derives the exact Data folder from the source app and the history entry.
  func chooseClipboardAppFolder(_ expected: URL, appName: String) async -> URL? {
    let name = appName.components(separatedBy: .newlines).joined(separator: " ")
    let selection = ClipboardAppFolderSelection(expected: expected, appName: name)
    let panel = NSOpenPanel()
    panel.message = ShellStrings.shared.text(ClipboardStringKey.chooseAppFolder, name)
    panel.prompt = ShellStrings.shared.text(ClipboardStringKey.allowAppFolder)
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = false
    panel.allowsMultipleSelection = false
    panel.resolvesAliases = false
    panel.directoryURL = expected
    panel.delegate = selection
    guard await run(panel), let folder = panel.url, selection.accepts(folder) else { return nil }
    return folder
  }

  /// Folders only (`files.pickFolder`); nil when cancelled or another system panel is open.
  func chooseFolders() async -> [URL]? {
    let panel = NSOpenPanel()
    panel.message = ShellStrings.shared.text(.folderPickTitle)
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = false
    panel.allowsMultipleSelection = true
    return await run(panel) ? panel.urls : nil
  }

  /// Single folder picker for save location (`saveLocation.pick`); nil when cancelled or another
  /// system panel is open.
  func chooseSaveFolder(startingAt directoryURL: URL?, message: String) async -> URL? {
    let panel = NSOpenPanel()
    panel.message = message
    panel.prompt = ShellStrings.shared.text(RecordingOptionsStringKey.folderPrompt)
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = true
    panel.allowsMultipleSelection = false
    if let directoryURL {
      panel.directoryURL = URL(
        filePath: directoryURL.path(percentEncoded: false), directoryHint: .notDirectory)
    }
    return await run(panel) ? panel.url : nil
  }

  /// Application bundles (`apps.pick`), starting in /Applications; nil when cancelled or
  /// another system panel is open.
  func chooseApps() async -> [URL]? {
    let panel = NSOpenPanel()
    panel.message = ShellStrings.shared.text(.appPickTitle)
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = true
    panel.allowedContentTypes = [.applicationBundle]
    panel.directoryURL = URL(filePath: "/Applications", directoryHint: .isDirectory)
    return await run(panel) ? panel.urls : nil
  }

  /// File save dialog for choosing an output file; when `aboveIsland` is true, stays above both
  /// `IslandWindow` (25) and `IslandLightboxWindow` (26).
  func chooseSaveFile(suggestedName: String, contentType: UTType, aboveIsland: Bool = false)
    async -> URL?
  {
    let panel = NSSavePanel()
    panel.title = ShellStrings.shared.text(.fileSaveTitle)
    panel.allowedContentTypes = [contentType]
    panel.canCreateDirectories = true
    panel.isExtensionHidden = false
    panel.nameFieldStringValue = suggestedName
    return await run(panel, aboveIsland: aboveIsland) ? panel.url : nil
  }

  /// Where to save under `suggestedName`; `contentType` restricts the panel to that type. Nil
  /// when cancelled or another system panel is open.
  func chooseSaveLocation(suggestedName: String, contentType: UTType? = nil) async -> URL? {
    let panel = NSSavePanel()
    panel.title = ShellStrings.shared.text(.fileSaveTitle)
    if let contentType { panel.allowedContentTypes = [contentType] }
    panel.nameFieldStringValue = suggestedName
    return await run(panel) ? panel.url : nil
  }

  private func run(_ panel: NSSavePanel, aboveIsland: Bool = false) async -> Bool {
    guard !isOpen, !Task.isCancelled,
      let screen = try? arbiter.tryClaim([.interactiveScreen], owner: .user(.systemPanel))
    else { return false }
    isOpen = true
    lowerPanel()
    let level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 2)
    var levelObserver: (any NSObjectProtocol)?
    if aboveIsland {
      panel.level = level
      levelObserver = NotificationCenter.default.addObserver(
        forName: NSWindow.didBecomeKeyNotification, object: panel, queue: .main
      ) { [weak panel] _ in
        MainActor.assumeIsolated { panel?.level = level }
      }
    }
    defer {
      if let levelObserver { NotificationCenter.default.removeObserver(levelObserver) }
      isOpen = false
      restorePanel()
      screen.release()
    }
    NSApp.activate()
    // A cancelled caller (a call that ended, its connection gone) closes the panel unanswered.
    return await withTaskCancellationHandler {
      await panel.begin() == .OK
    } onCancel: {
      Task { @MainActor in panel.cancel(nil) }
    }
  }
}

/// Validate the selection before the system grants access. Never inspect the directory or
/// resolve symlinks here. The panel holds its delegate weakly, so the caller reuses it on return.
private final class ClipboardAppFolderSelection: NSObject, NSOpenSavePanelDelegate {
  private let expected: URL
  private let appName: String

  init(expected: URL, appName: String) {
    self.expected = expected
    self.appName = appName
  }

  func accepts(_ url: URL) -> Bool {
    ClipboardCapture.localFile(url) && url.path.utf8.elementsEqual(expected.path.utf8)
  }

  func panel(_ sender: Any, validate url: URL) throws {
    guard accepts(url) else {
      throw WrongFolder(
        errorDescription: ShellStrings.shared.text(ClipboardStringKey.wrongAppFolder, appName))
    }
  }

  private nonisolated struct WrongFolder: LocalizedError {
    let errorDescription: String?
  }
}
