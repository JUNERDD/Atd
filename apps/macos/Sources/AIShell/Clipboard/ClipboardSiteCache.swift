import Foundation

/// A bounded cache in the private archive. Only record IDs and rasterized icons go to disk.
/// Losing an icon must not block recording, pruning, or recovering the history.
nonisolated struct ClipboardSiteCache {
  private static let limit = 64
  private var images: [String: Data] = [:]
  private var owners: [String: String] = [:]
  private var recency: [String] = []

  private func file(in folder: URL) -> URL { folder.appending(path: "icons.plist") }

  subscript(host: String) -> Data? {
    mutating get {
      guard let id = owners[host] else { return nil }
      recency.removeAll { $0 == host }
      recency.append(host)
      return images[id]
    }
  }

  mutating func load(in folder: URL, lookup: (String) -> ClipboardArchive.Entry?) {
    let path = file(in: folder)
    guard FileManager.default.fileExists(atPath: path.path) else { return }
    guard let size = try? path.resourceValues(forKeys: [.fileSizeKey]).fileSize,
      size <= 2 * 1024 * 1024, let data = try? Data(contentsOf: path),
      let stored = try? PropertyListDecoder().decode([String: Data].self, from: data),
      stored.count <= Self.limit
    else { return clear(in: folder) }
    for (id, png) in stored {
      guard let entry = lookup(id), entry.kind == .link, png.count <= 24 * 1024,
        let host = ClipboardIcons.host(entry.text), owners[host] == nil
      else { continue }
      images[entry.id] = png
      owners[host] = entry.id
      recency.append(host)
    }
    if images.count != stored.count { persist(in: folder) }
  }

  mutating func insert(_ png: Data, for host: String, id: String, in folder: URL) {
    guard owners[host] == nil else { return }
    if recency.count >= Self.limit,
      let victim = owners.removeValue(forKey: recency.removeFirst())
    {
      images.removeValue(forKey: victim)
    }
    recency.append(host)
    images[id] = png
    owners[host] = id
    persist(in: folder)
  }

  var recordIDs: Set<String> { Set(images.keys) }

  mutating func remove(_ ids: Set<String>, in folder: URL) {
    guard !ids.isDisjoint(with: images.keys) else { return }
    owners = owners.filter { !ids.contains($0.value) }
    images = images.filter { !ids.contains($0.key) }
    recency.removeAll { owners[$0] == nil }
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
