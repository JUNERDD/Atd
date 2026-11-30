import AIChromeChannelKit
import AppKit
import Foundation

/// The extension folder's place in the channel (``ChromeExtensionFolder``): prepared at start and
/// on Refresh, reported in `computer.state` (with each connected profile's `outdated`), named in
/// every `welcome` (`extensionBuild`) so an extension loaded from it reloads onto a new build, and
/// shown in Finder on the person's request.
extension ChromeChannel {
  /// Points the folder at `bundle`'s embedded extension, or at `developmentFolder` (a Debug app's
  /// checkout build, reported where it is), and prepares it; part of
  /// ``start(bundle:home:locationsDirectory:developmentFolder:)``. A `locationsDirectory` (tests)
  /// also holds the folder, so a test never writes the person's Application Support.
  func startExtensionFolder(bundle: Bundle, locationsDirectory: URL?, developmentFolder: URL?) {
    if let developmentFolder {
      extensionFolder.configure { ChromeExtensionInstall.link(developmentFolder) }
    } else {
      let source = ChromeExtensionInstall.source(in: bundle)
      let bundleId = bundle.bundleIdentifier ?? ProcessInfo.processInfo.processName
      let override = locationsDirectory?.appending(
        path: ChromeHostLocations.extensionFolderName, directoryHint: .isDirectory)
      extensionFolder.configure {
        ChromeExtensionInstall.prepare(source: source) { () throws(ChromeHostError) -> URL in
          if let override { return override }
          return try ChromeHostLocations.extensionFolder(bundleId: bundleId)
        }
      }
    }
    Task { [weak self] in await self?.refreshExtensionFolder(force: false) }
  }

  /// Prepares the folder (`force` for Refresh, see ``ChromeExtensionFolder/prepare(force:)``) and,
  /// when what it reports changed, sends the new `computer.state` and `welcome`s.
  func refreshExtensionFolder(force: Bool) async {
    guard let (outcome, changed) = await extensionFolder.prepare(force: force) else { return }
    switch outcome {
    case .failed(let reason):
      logShell(.error, category: "chrome-host", "extension_folder_failed: \(reason)")
    case .installed(_, let build) where changed:
      logShell(.info, category: "chrome-host", "extension_folder_installed build=\(build)")
    case .linked where changed:
      logShell(.info, category: "chrome-host", "extension_folder_linked")
    case .installed, .linked, .unbundled: break
    }
    guard changed else { return }
    environment.onStateChange()
    refreshWelcomes()
  }

  /// `computer.chrome.revealFolder`: selects the folder in Finder; false unless it is installed.
  func revealExtensionFolder() -> Bool {
    guard let folder = extensionFolder.installedFolder else { return false }
    NSWorkspace.shared.activateFileViewerSelecting([folder])
    return true
  }

  /// Whether `installationId`'s extension is connected now but runs another build than the
  /// folder's: it was loaded from some other folder, so it cannot follow the app's updates. A
  /// `hello` without a build (an extension older than the stamp) counts as another build.
  func isOutdated(_ installationId: String) -> Bool {
    guard links.link(installationId) != nil, let installed = extensionFolder.installedBuild else {
      return false
    }
    return session(of: installationId)?.hello?.build != installed
  }
}
