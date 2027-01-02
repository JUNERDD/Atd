import Foundation

/// A bounded cache in the private archive. Only record IDs and rasterized icons go to disk.
/// Losing an icon must not block recording, pruning, or recovering the history.
nonisolated struct ClipboardSiteCache {
  private static let limit = 64
  private var images: [String: Data] = [:]
  private var owners: [String: String] = [:]

  private func file(in folder: URL) -> URL { folder.appending(path: "icons.plist") }

  subscript(host: String) -> Data? {
    owners[host].flatMap { images[$0] }
  }

  mutating func load(in folder: URL, records: [ClipboardArchive.Entry]) {
    let path = file(in: folder)
    guard FileManager.default.fileExists(atPath: path.path) else { return }
    guard let size = try? path.resourceValues(forKeys: [.fileSizeKey]).fileSize,
      size <= 2 * 1024 * 1024, let data = try? Data(contentsOf: path),
      let stored = try? PropertyListDecoder().decode([String: Data].self, from: data),
      stored.count <= Self.limit
    else { return clear(in: folder) }
    for entry in records where entry.kind == .link {
      guard let png = stored[entry.id], png.count <= 24 * 1024,
        let host = ClipboardIcons.host(entry.text), owners[host] == nil
      else { continue }
      images[entry.id] = png
      owners[host] = entry.id
    }
    if images.count != stored.count { persist(in: folder) }
  }

  mutating func insert(_ png: Data, for host: String, id: String, in folder: URL) {
    guard owners[host] == nil else { return }
    if images.count >= Self.limit, let victim = owners.first {
      images.removeValue(forKey: victim.value)
      owners.removeValue(forKey: victim.key)
    }
    images[id] = png
    owners[host] = id
    persist(in: folder)
  }

  mutating func remove(_ ids: Set<String>, in folder: URL) {
    guard !ids.isDisjoint(with: images.keys) else { return }
    owners = owners.filter { !ids.contains($0.value) }
    images = images.filter { !ids.contains($0.key) }
    persist(in: folder)
  }

  mutating func clear(in folder: URL) {
    self = Self()
    try? FileManager.default.removeItem(at: file(in: folder))
  }

  private func persist(in folder: URL) {
    let url = file(in: folder)
    do {
      guard !images.isEmpty else {
        try FileManager.default.removeItem(at: url)
        return
      }
      try PropertyListEncoder().encode(images).write(to: url, options: .atomic)
      try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    } catch {
      try? FileManager.default.removeItem(at: url)
    }
  }
}
