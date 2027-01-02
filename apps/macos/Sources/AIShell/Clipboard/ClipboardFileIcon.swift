import AppKit
import UniformTypeIdentifiers

/// The history list and file preview share one lookup per file type.
enum ClipboardFileIcon {
  private nonisolated final class Artwork: Sendable {
    let small: Data?
    let large: Data?

    init(_ icon: NSImage) {
      small = WorkspaceIcon.png(icon, pixels: 44, maxBytes: 24 * 1024)
      large = WorkspaceIcon.png(icon, pixels: 128, maxBytes: 96 * 1024)
    }
  }

  private static let cache: NSCache<NSString, Artwork> = {
    let cache = NSCache<NSString, Artwork>()
    cache.countLimit = 64
    return cache
  }()
  private static var pending: [String: Task<Artwork, Never>] = [:]

  static func prepare(_ files: [URL]) {
    for url in files where pending.count < 10 {
      guard let key = key(for: url), cache.object(forKey: key as NSString) == nil else { continue }
      _ = load(key)
    }
  }

  static func png(for url: URL, large: Bool = false, folder: Bool = false) async -> Data? {
    guard !Task.isCancelled, let key = key(for: url, folder: folder) else { return nil }
    let artwork: Artwork
    if let cached = cache.object(forKey: key as NSString) {
      artwork = cached
    } else {
      artwork = await load(key).value
    }
    return large ? artwork.large : artwork.small
  }

  /// A URL may point through a symlink to a protected or network volume. Never
  /// probe its path or keep a file name in the type cache.
  private static func key(for url: URL, folder: Bool = false) -> String? {
    guard ClipboardCapture.localFile(url) else { return nil }
    return folder || url.hasDirectoryPath ? "/" : url.pathExtension.lowercased()
  }

  private static func load(_ key: String) -> Task<Artwork, Never> {
    if let request = pending[key] { return request }
    let request = Task(priority: .utility) {
      let artwork = await render(key)
      pending[key] = nil
      if artwork.small != nil || artwork.large != nil {
        cache.setObject(artwork, forKey: key as NSString)
      }
      return artwork
    }
    pending[key] = request
    return request
  }

  @concurrent
  private nonisolated static func render(_ key: String) async -> Artwork {
    let type: UTType =
      key == "/" ? .folder : UTType(filenameExtension: key) ?? .data
    return Artwork(NSWorkspace.shared.icon(for: type))
  }
}
