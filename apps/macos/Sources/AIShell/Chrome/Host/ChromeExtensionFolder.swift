import AICore
import Foundation

/// The extension folder the shell keeps for the person to load with Chrome's Load unpacked
/// (`extensionFolder` in `computer.state`): this build's embedded release flavor, copied to a
/// path under Application Support that never changes
/// (``ChromeHostLocations/extensionFolder(bundleId:)``). When an updated app brings another build,
/// the next preparation replaces the folder in one step (``ChromeExtensionInstall``) and the
/// channel's `welcome` names the new build, onto which an extension loaded from there reloads
/// itself.
///
/// Preparations run off the main actor and are coalesced: a caller arriving while one runs waits
/// for it, and a forced one (Refresh) runs once more after it, so the person's click observes the
/// folder as it is after the click.
final class ChromeExtensionFolder {
  typealias Outcome = ChromeExtensionInstall.Outcome
  /// Resolves the folder's location; run with each preparation, off the main actor.
  typealias Target = @Sendable () throws(ChromeHostError) -> URL

  /// The last preparation's outcome; nil until the first one ends, reported as `preparing`.
  private(set) var outcome: Outcome?
  private var source: URL?
  private var target: Target?
  private var task: Task<Outcome, Never>?

  /// What `computer.state` reports.
  var state: ComputerChromeState.ExtensionFolder {
    switch outcome {
    case nil: .init(status: .preparing, path: nil)
    case .installed(let folder, _):
      .init(status: .installed, path: ChromeExtensionInstall.entryPath(of: folder))
    case .unbundled: .init(status: .unbundled, path: nil)
    case .failed: .init(status: .failed, path: nil)
    }
  }

  /// The folder, once it holds the embedded extension.
  var installedFolder: URL? {
    guard case .installed(let folder, _) = outcome else { return nil }
    return folder
  }

  /// The build stamp in the folder, once it holds the embedded extension.
  var installedBuild: String? {
    guard case .installed(_, let build) = outcome else { return nil }
    return build
  }

  /// Sets where the embedded extension is (nil or missing: this build has none) and where it goes.
  func configure(source: URL?, target: @escaping Target) {
    self.source = source
    self.target = target
  }

  /// Prepares the folder and returns that preparation's outcome, with whether what the folder
  /// reports (``state`` and ``installedBuild``) changed; nil before ``configure(source:target:)``.
  func prepare(force: Bool) async -> (outcome: Outcome, changed: Bool)? {
    guard let target else { return nil }
    let source = source
    let hadInFlight = task != nil
    var next = await coalescedRun(source: source, target: target)
    if force, hadInFlight { next = await coalescedRun(source: source, target: target) }
    let before = (state, installedBuild)
    outcome = next
    return (next, before != (state, installedBuild))
  }

  private func coalescedRun(source: URL?, target: @escaping Target) async -> Outcome {
    let task: Task<Outcome, Never>
    if let existing = self.task {
      task = existing
    } else {
      let created = Task.detached { ChromeExtensionInstall.prepare(source: source, target: target) }
      self.task = created
      task = created
    }
    let outcome = await task.value
    if self.task == task { self.task = nil }
    return outcome
  }
}
