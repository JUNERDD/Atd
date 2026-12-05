import Darwin
import Foundation

/// The file work behind ``ChromeExtensionFolder``, run off the main actor: copies the extension a
/// Release build embeds (`Contents/Resources/chrome-extension`) to the folder the person loads with
/// Chrome's Load unpacked (``ChromeHostLocations/extensionFolder(bundleId:)``).
///
/// The folder belongs to the app: nothing else writes it, and the app replaces it whole whenever
/// its build stamp (`build.json`, which every extension build writes last) differs from the
/// embedded one. Chrome keeps running an unpacked extension from the folder's path, so the
/// replacement must never leave that path missing or half-written while the extension may reload:
/// the new tree is copied into a hidden sibling first and then exchanged with the old one in a
/// single `renamex_np(RENAME_SWAP)`, which also replaces a symbolic link or a file at the path by
/// the directory.
///
/// A Debug app embeds nothing; the one `pnpm dev` opens is told where the checkout's development
/// build is (``developmentFolderVariable``) and reports that folder as it is (``link(_:)``).
nonisolated enum ChromeExtensionInstall {
  /// What one preparation found.
  enum Outcome: Equatable, Sendable {
    /// `folder` holds the embedded extension, whose build stamp is `build`.
    case installed(folder: URL, build: String)
    /// `folder` is a development build of the extension that the shell reports but does not
    /// manage: never copied, and no build to match, because that extension reloads itself from
    /// its own folder whenever it is rebuilt.
    case linked(folder: URL)
    /// This build embeds no extension (a Debug or SwiftPM build), or a Debug app's development
    /// build has not been built yet.
    case unbundled
    /// The folder could not be prepared; `reason` is for the shell log only.
    case failed(reason: String)
  }

  /// The checkout's development build of the extension (`apps/chrome-extension/dist/dev`), which
  /// `pnpm dev` passes to the Debug app it opens; a Release app never reads it.
  static let developmentFolderVariable = "AI_CHROME_EXTENSION_DIR"

  /// The embedded extension's folder in `bundle`; it exists only in a Release build.
  static func source(in bundle: Bundle) -> URL? {
    bundle.resourceURL?.appending(path: "chrome-extension", directoryHint: .isDirectory)
  }

  /// ``developmentFolderVariable`` as a folder; nil when it is unset or not an absolute path.
  static func developmentFolder(
    environment: [String: String] = ProcessInfo.processInfo.environment
  ) -> URL? {
    guard let path = environment[developmentFolderVariable], path.hasPrefix("/") else { return nil }
    return URL(filePath: path, directoryHint: .isDirectory)
  }

  /// Reports the development build at `folder` as it is: `linked` once it holds a manifest,
  /// `unbundled` until `pnpm build:extension` or `pnpm dev:extension` first writes it.
  static func link(_ folder: URL) -> Outcome {
    fileType(of: folder) == S_IFDIR
      && fileType(of: folder.appending(path: "manifest.json")) == S_IFREG
      ? .linked(folder: folder) : .unbundled
  }

  /// Makes `target()` hold the extension at `source`, copying only when its build differs.
  static func prepare(source: URL?, target: () throws(ChromeHostError) -> URL) -> Outcome {
    guard let source, status(of: source) != nil else { return .unbundled }
    guard fileType(of: source) == S_IFDIR, let build = Self.build(in: source),
      fileType(of: source.appending(path: "manifest.json")) == S_IFREG
    else {
      return .failed(reason: "\(source.path(percentEncoded: false)) is not a complete extension.")
    }
    do throws(ChromeHostError) {
      let folder = try target()
      if !holds(folder, build: build) { try replace(folder, with: source) }
      guard holds(folder, build: build) else {
        return .failed(reason: "\(folder.path(percentEncoded: false)) does not hold \(build).")
      }
      return .installed(folder: folder, build: build)
    } catch {
      return .failed(reason: error.description)
    }
  }

  /// The build stamp in `folder`'s `build.json`, `{"build": "<1 to 64 characters>"}`; nil when the
  /// file is missing, not a regular file, or not such a stamp.
  private static func build(in folder: URL) -> String? {
    let file = folder.appending(path: "build.json", directoryHint: .notDirectory)
    guard let status = status(of: file), status.st_mode & S_IFMT == S_IFREG,
      status.st_size <= 4_096, let data = try? Data(contentsOf: file),
      let stamp = try? JSONDecoder().decode(BuildStamp.self, from: data),
      // The channel's schema bounds the stamp in UTF-16 code units, as TypeBox counts them.
      (1...64).contains(stamp.build.utf16.count)
    else { return nil }
    return stamp.build
  }

  private struct BuildStamp: Decodable {
    let build: String
  }

  /// Whether `folder` is a real directory (not a symbolic link to one) holding a manifest and the
  /// build `build`.
  private static func holds(_ folder: URL, build: String) -> Bool {
    fileType(of: folder) == S_IFDIR && Self.build(in: folder) == build
      && fileType(of: folder.appending(path: "manifest.json")) == S_IFREG
  }

  /// Copies `source` into the hidden staging sibling of `folder`, then puts it in place: exchanged
  /// with whatever is at `folder` in one step, or renamed there when nothing is. The staging name
  /// is fixed, so a copy a crash left behind, or an old tree that could not be removed after the
  /// exchange, is removed by the next preparation.
  private static func replace(_ folder: URL, with source: URL) throws(ChromeHostError) {
    let files = FileManager.default
    // No trailing slash: after an exchange this name may hold a symbolic link, which removing it
    // must delete itself, never what it points to.
    let staging = folder.deletingLastPathComponent()
      .appending(path: ".\(folder.lastPathComponent).staging", directoryHint: .notDirectory)
    let stagingPath = entryPath(of: staging)
    let folderPath = entryPath(of: folder)
    if status(of: staging) != nil {
      do { try files.removeItem(at: staging) } catch {
        throw ChromeHostError(description: "\(stagingPath) could not be removed: \(error)")
      }
    }
    do { try files.copyItem(at: source, to: staging) } catch {
      try? files.removeItem(at: staging)
      throw ChromeHostError(
        description:
          "The extension could not be copied to \(stagingPath): \(error.localizedDescription)"
      )
    }
    let exchanges = status(of: folder) != nil
    let moved =
      exchanges
      ? renamex_np(stagingPath, folderPath, UInt32(RENAME_SWAP)) : rename(stagingPath, folderPath)
    guard moved == 0 else {
      let reason = String(cString: strerror(errno))
      try? files.removeItem(at: staging)
      throw ChromeHostError(description: "\(folderPath) could not be replaced: \(reason).")
    }
    // After an exchange the staging name holds the previous tree (or link, or file).
    if exchanges { try? files.removeItem(at: staging) }
  }

  /// `lstat` of `url`, which never follows a symbolic link; nil when it cannot be read.
  private static func status(of url: URL) -> stat? {
    var status = stat()
    return lstat(entryPath(of: url), &status) == 0 ? status : nil
  }

  /// `url`'s path without the trailing slash a directory URL carries, which would make `lstat` and
  /// `rename` resolve a symbolic link at the last component (or refuse a file there) instead of
  /// acting on the entry itself. It is also the path as Finder and Chrome's folder picker show it.
  static func entryPath(of url: URL) -> String {
    var path = url.path(percentEncoded: false)
    while path.count > 1, path.hasSuffix("/") { path.removeLast() }
    return path
  }

  private static func fileType(of url: URL) -> mode_t? {
    status(of: url).map { $0.st_mode & S_IFMT }
  }
}
