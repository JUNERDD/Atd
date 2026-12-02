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
