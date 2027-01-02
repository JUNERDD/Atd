import AICore
import Foundation

/// One private file per record, including its image if present. Removing a record removes
/// its payload, and pinning or copying one item again never rewrites the rest of the history.
actor ClipboardArchive {
  private static let byteLimit = 48 * 1024 * 1024
  private static let textLimit = 2 * 1024 * 1024
  private var folder: URL
  private var sites = ClipboardSiteCache()
  private var items: [Entry] = []
  private var revision = 0
  private var lastCopy: (base: Int, removed: [String])?
  private(set) var preferences = Preferences()
  private var loaded = false
  private var config: URL { folder.appending(path: "settings.plist") }
  private func file(_ id: String) -> URL { folder.appending(path: id + ".clip") }

  init(directory: URL) {
    folder = directory.appending(path: "Clipboard", directoryHint: .isDirectory)
  }

  func load() throws -> Preferences {
    // A failed retry must not replace a usable snapshot or its exclusion rules with defaults.
    let manager = FileManager.default
    let paths: [URL]
    do {
      paths = try manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
    } catch CocoaError.fileReadNoSuchFile {
      guard !loaded else { throw CocoaError(.fileReadNoSuchFile) }
      loaded = true
      return preferences
    }
    var next = Preferences()
    if paths.contains(where: { $0.lastPathComponent == config.lastPathComponent }) {
      next = try PropertyListDecoder().decode(Preferences.self, from: Data(contentsOf: config))
      guard next.isValid else { throw CocoaError(.fileReadCorruptFile) }
    }
    let records: [Entry] = try paths.filter { $0.pathExtension == "clip" }.compactMap { url in
      let data = try Data(contentsOf: url)
      guard
        var entry = try? PropertyListDecoder().decode(Entry.self, from: data),
        entry.isValid, url.lastPathComponent == entry.id + ".clip"
      else {
        try manager.removeItem(at: url)
        return nil
      }
      // Derived previews must never invalidate the original. Old records can
      // stay as they are, without rebuilding the whole archive on launch.
      if let png = entry.picturePreview,
        entry.kind != .image || !ClipboardCapture.validPicturePreview(png)
      {
        entry.picturePreview = nil
      }
      if let png = entry.filePreview,
        entry.files.count != 1 || !ClipboardCapture.validFilePreview(png)
      {
        entry.filePreview = nil
        try save(entry, at: url)
      }
      return entry
    }
    invalidate()
    preferences = next
    items = records.sorted { $0.copiedAt > $1.copiedAt }
    sites = ClipboardSiteCache()
    if preferences.siteIcons {
      sites.load(in: folder, records: items)
    } else {
      sites.clear(in: folder)
    }
    _ = try prune()
    // Upgrade missing metadata in memory only, after discarding expired items.
    for index in items.indices { items[index].prepareDetails() }
    loaded = true
    return preferences
  }

  /// Validate against the live archive in the same actor turn as the save and trim.
  /// A rejection leaves both recording and storage untouched, even if the UI was stale.
  func configure(_ next: Preferences, confirmReduction: Bool) throws -> Bool {
    guard loaded, next.isValid, next.permitsCount(counts.pinned),
      next.maxItems == preferences.maxItems || next.permitsCount(items.count) || confirmReduction
    else { return false }
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    try save(next, at: config)
    preferences = next
    if !next.siteIcons { sites.clear(in: folder) }
    loaded = true
    try prune()
    return true
  }

  private func save(_ object: some Encodable, at url: URL) throws {
    let data = try PropertyListEncoder().encode(object)
    try data.write(to: url, options: .atomic)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
  }

  var counts: (total: Int, pinned: Int) {
    (items.count, items.count(where: \.pinned))
  }

  /// Most reads follow one copy. A missed update, pin edit, or bulk removal needs a
  /// full snapshot, so no journal of old clipboard content is kept.
  func list(since: Int?) -> (revision: Int, removed: [String]?, records: [ClipsStateResult.Record])
  {
    if since == revision { return (revision, [], []) }
    if let lastCopy, lastCopy.base == since, let first = items.first {
      return (revision, lastCopy.removed, [first.record])
    }
    return (revision, nil, items.map(\.record))
  }

  private func invalidate() {
    revision += 1
    lastCopy = nil
  }

  func item(_ id: String) throws -> Entry {
    guard let item = items.first(where: { $0.id == id }) else {
      throw CocoaError(.fileReadNoSuchFile)
    }
    return item
  }

  /// A hidden history window may prepare only the first picture it would
  /// actually display. Pinning takes precedence over copy time.
  func picture(_ id: String, firstOnly: Bool) -> Entry? {
    let candidate = firstOnly ? (items.first(where: \.pinned) ?? items.first) : try? item(id)
    guard let candidate, candidate.id == id,
      candidate.kind == .image || candidate.filePreview != nil
    else { return nil }
    return candidate
  }

  /// A recording copy is immediately usable. A late cover cannot restore a
  /// deleted record, move it ahead of newer copies or evict unrelated data.
  func storeCover(_ png: Data, for entry: Entry) throws -> Bool {
    guard !Task.isCancelled, preferences.enabled, preferences.recordingCovers,
      preferences.fileSnapshots, entry.kind == .file, entry.files.count == 1,
      let index = items.firstIndex(where: { $0.id == entry.id }),
      items[index].copiedAt == entry.copiedAt, items[index].filePreview == nil,
      items[index].files == entry.files, ClipboardCapture.validFilePreview(png),
      items.reduce(png.count, { $0 + $1.bytes }) <= Self.byteLimit
    else { return false }
    var updated = items[index]
    updated.filePreview = png
    try save(updated, at: file(updated.id))
    items[index] = updated
    let base = revision
    invalidate()
    if index == 0 { lastCopy = (base, []) }
    return true
  }

  func pin(_ id: String) throws {
    guard let index = items.firstIndex(where: { $0.id == id }) else {
      throw CocoaError(.fileReadNoSuchFile)
    }
    var item = items[index]
    guard item.pinned || preferences.permitsCount(counts.pinned + 1) else {
      throw CocoaError(.validationMissingMandatoryProperty)
    }
    item.pinned.toggle()
    try save(item, at: file(id))
    items[index] = item
    invalidate()
  }

  func remove(_ id: String) throws {
    let existing = try item(id)
    try removeFiles([file(existing.id)])
  }

  func cachedIcon(for host: String) -> Data? {
    preferences.siteIcons ? sites[host] : nil
  }

  func storeIcon(_ png: Data, for host: String, id: String) {
    guard !Task.isCancelled, preferences.siteIcons, (try? item(id)) != nil else { return }
    sites.insert(png, for: host, id: id, in: folder)
  }

  func clear() throws {
    sites.clear(in: folder)
    invalidate()
    let files: [URL]
    do {
      files = try FileManager.default.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: nil)
    } catch CocoaError.fileReadNoSuchFile {
      items.removeAll()
      return
    }
    try removeFiles(files.filter { $0.pathExtension == "clip" })
    items.removeAll()
  }

  /// Compact the array once, including on partial failure. Entries whose files could not
  /// be removed remain available for retry.
  private func removeFiles(_ files: [URL]) throws {
    guard !files.isEmpty else { return }
    invalidate()
    var removed = Set<String>()
    defer {
      items.removeAll { removed.contains($0.id) }
      sites.remove(removed, in: folder)
    }
    for url in files {
      do {
        try FileManager.default.removeItem(at: url)
      } catch CocoaError.fileNoSuchFile {
        // The file has already disappeared outside the app.
      }
      removed.insert(url.deletingPathExtension().lastPathComponent)
    }
  }

  /// Pins survive expiration. The capacity limit evicts the oldest unpinned
  /// items first, with a separate bound on the searchable text sent to WebKit.
  @discardableResult
  func prune() throws -> Bool {
    try !trim().isEmpty
  }

  private func trim() throws -> [URL] {
    let cutoff = preferences.cutoff
    var files: [URL] = []
    var bytes = 0
    var textBytes = 0
    for item in items {
      if !item.pinned && item.copiedAt < cutoff {
        files.append(file(item.id))
      } else {
        bytes += item.bytes
        textBytes += item.text.utf8.count
      }
    }
    // Entries are newest first. Walk back only through live, unpinned candidates.
    for item in items.reversed() where !item.pinned && item.copiedAt >= cutoff {
      guard
        !preferences.permitsCount(items.count - files.count)
          || bytes > Self.byteLimit || textBytes > Self.textLimit
      else { break }
      files.append(file(item.id))
      bytes -= item.bytes
      textBytes -= item.text.utf8.count
    }
    try removeFiles(files)
    return files
  }

  func append(_ captured: ClipboardCapture) throws -> Entry? {
    guard loaded, preferences.enabled,
      !preferences.excluded.contains(where: {
        $0.bundleId == captured.bundleId
      }), var entry = captured.entry(fileSnapshots: preferences.fileSnapshots), entry.isValid
    else { return nil }
    // A file's identity is its URL. A new copy replaces its preview, even with nil.
    if let previous = items.first(where: {
      $0.kind == entry.kind && $0.text == entry.text && $0.files == entry.files
        && $0.image == entry.image
    }) {
      entry.id = previous.id
      entry.pinned = previous.pinned
      entry.details = previous.details
    } else if !preferences.permitsCount(items.count + 1)
      && !preferences.permitsCount(counts.pinned + 1)
    {
      return nil
    }
    // Reject a copy that can't fit alongside the pins before evicting anything.
    // Discard an optional preview before giving up the original.
    var remaining = Self.byteLimit
    var remainingText = Self.textLimit
    for item in items where item.pinned && item.id != entry.id {
      remaining -= item.bytes
      remainingText -= item.text.utf8.count
    }
    if entry.bytes > remaining {
      entry.filePreview = nil
      entry.picturePreview = nil
    }
    guard entry.bytes <= remaining, entry.text.utf8.count <= remainingText else { return nil }
    entry.prepareDetails()
    try save(entry, at: file(entry.id))
    let base = revision
    invalidate()
    items.removeAll { $0.id == entry.id }
    items.insert(entry, at: 0)
    let removed = try trim()
    if items.first?.id == entry.id {
      lastCopy = (base, removed.map { $0.deletingPathExtension().lastPathComponent })
      return entry
    }
    return nil
  }
}
