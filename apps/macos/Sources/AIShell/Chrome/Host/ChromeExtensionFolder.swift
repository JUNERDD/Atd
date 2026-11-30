import AICore
import Foundation

/// The extension folder the shell keeps for the person to load with Chrome's Load unpacked
/// (`extensionFolder` in `computer.state`): this build's embedded release flavor, copied to a
/// path under Application Support that never changes
/// (``ChromeHostLocations/extensionFolder(bundleId:)``). When an updated app brings another build,
/// the next preparation replaces the folder in one step (``ChromeExtensionInstall``) and the
/// channel's `welcome` names the new build, onto which an extension loaded from there reloads
/// itself. A Debug app instead reports the checkout's development build where it is
/// (``ChromeExtensionInstall/Outcome/linked(folder:)``), with no build for `welcome` to name.
///
/// Preparations run off the main actor and are coalesced: a caller arriving while one runs waits
/// for it, and a forced one (Refresh) runs once more after it, so the person's click observes the
/// folder as it is after the click.
final class ChromeExtensionFolder {
  typealias Outcome = ChromeExtensionInstall.Outcome
  /// One preparation's file work; run off the main actor.
  typealias Preparation = @Sendable () -> Outcome

  /// The last preparation's outcome; nil until the first one ends, reported as `preparing`.
  private(set) var outcome: Outcome?
  private var preparation: Preparation?
  private var task: Task<Outcome, Never>?

  /// What `computer.state` reports.
  var state: ComputerChromeState.ExtensionFolder {
    switch outcome {
    case nil: .init(status: .preparing, path: nil)
    case .installed(let folder, _), .linked(let folder):
      .init(status: .installed, path: ChromeExtensionInstall.entryPath(of: folder))
    case .unbundled: .init(status: .unbundled, path: nil)
    case .failed: .init(status: .failed, path: nil)
    }
  }

  /// The folder, once it holds the extension to load.
  var installedFolder: URL? {
    switch outcome {
    case .installed(let folder, _), .linked(let folder): folder
    case nil, .unbundled, .failed: nil
    }
  }

  /// The build stamp in the folder, once it holds the embedded extension; nil for a development
  /// build, whose extension follows its own folder.
  var installedBuild: String? {
    guard case .installed(_, let build) = outcome else { return nil }
    return build
  }

  /// Sets what each preparation does: copy the embedded extension
  /// (``ChromeExtensionInstall/prepare(source:target:)``) or report a development build
  /// (``ChromeExtensionInstall/link(_:)``).
  func configure(_ preparation: @escaping Preparation) {
    self.preparation = preparation
  }

  /// Prepares the folder and returns that preparation's outcome, with whether what the folder
  /// reports (``state`` and ``installedBuild``) changed; nil before ``configure(_:)``.
  func prepare(force: Bool) async -> (outcome: Outcome, changed: Bool)? {
    guard let preparation else { return nil }
    let hadInFlight = task != nil
    var next = await coalescedRun(preparation)
    if force, hadInFlight { next = await coalescedRun(preparation) }
    let before = (state, installedBuild)
    outcome = next
    return (next, before != (state, installedBuild))
  }

  private func coalescedRun(_ preparation: @escaping Preparation) async -> Outcome {
    let task: Task<Outcome, Never>
    if let existing = self.task {
      task = existing
    } else {
      let created = Task.detached { preparation() }
      self.task = created
      task = created
    }
    let outcome = await task.value
    if self.task == task { self.task = nil }
    return outcome
  }
}
