import AICore
import Foundation
import GRDB

/// One actor serializes preference changes, archive mutations and their visible revisions.
actor ClipboardArchive {
  private let folder: URL
  private var sites = ClipboardSiteCache()
  private var backing: ClipboardStore?
  private var pages = ClipboardStore.Pages()
  private var revision = 0 {
    didSet { pages = ClipboardStore.Pages() }
  }
  private let thumbnails: NSCache<NSString, NSData> = {
    let cache = NSCache<NSString, NSData>()
    cache.countLimit = 128
    cache.totalCostLimit = 3 * 1024 * 1024
    return cache
  }()
  private(set) var preferences = Preferences()

  init(directory: URL) {
    folder = directory.appending(path: "Clipboard/History", directoryHint: .isDirectory)
  }

  private var store: ClipboardStore {
    get throws {
      guard let backing else { throw CocoaError(.fileReadUnknown) }
      return backing
    }
  }

  func load() throws -> Preferences {
    let opened = try ClipboardStore(folder: folder)
    let next = try opened.preferences()
    var icons = ClipboardSiteCache()
    if next.siteIcons {
      icons.load(in: folder) { try? opened.item($0) }
    } else {
      icons.clear(in: folder)
    }
    thumbnails.removeAllObjects()
    backing = opened
    preferences = next
    sites = icons
    revision += 1
    try prune()
    return preferences
  }

  /// Keep the choice and deletions atomic. Another copy or a changed pin while the
  /// confirmation was open can require a fresh confirmation or invalidate the choice.
  func configure(_ next: Preferences, confirmRemoval: Int?) throws -> Int {
    guard next.isValid else { throw CocoaError(.validationMissingMandatoryProperty) }
    let store = try store
    let policyChanged =
      next.days != preferences.days || next.maxItems != preferences.maxItems
      || next.maxMiB != preferences.maxMiB
    let pending = try store.queue.write { db in
      let usage = try ClipboardStore.Usage.read(db)
      guard next.permitsCount(usage.pinned), next.permitsBytes(usage.pinnedBytes) else {
        throw CocoaError(.validationMissingMandatoryProperty)
      }
      let count = policyChanged ? try ClipboardStore.removalCount(db, next) : 0
      if count > 0, count != confirmRemoval { return count }
      try ClipboardStore.save(next, db)
      try ClipboardStore.remove(count, db)
      return 0
    }
    guard pending == 0 else { return pending }
    preferences = next
    if !next.siteIcons { sites.clear(in: folder) }
    try committed()
    return 0
  }

  func usage() throws -> ClipboardStore.Usage {
    try store.queue.read { try ClipboardStore.Usage.read($0) }
  }

  func list(_ params: ClipsStateParams) throws -> ClipboardStore.Page {
    try pages.read(params, revision: revision, queue: store.queue)
  }

  func content(_ params: ClipsContentParams) throws -> ClipsContentResult {
    let item = try store.item(params.id, includeMedia: false)
    guard item.copiedAt == params.copiedAt else { throw CancellationError() }
    return .init(
      text: item.text, details: item.details,
      filePaths: item.kind == .file ? item.files.map(\.path) : nil)
  }

  func iconItem(_ id: String) throws -> Entry {
    try store.item(id, includeMedia: false)
  }

  func thumbnail(for entry: Entry) async -> Data? {
    guard entry.kind == .image, isCurrent(entry) else { return nil }
    let key = entry.id as NSString
    if let data = thumbnails.object(forKey: key) { return data as Data }
    guard let bytes = try? item(entry.id).image,
      let thumbnail = await ClipboardCapture.thumbnail(bytes), isCurrent(entry)
    else { return nil }
    thumbnails.setObject(thumbnail as NSData, forKey: key, cost: thumbnail.count)
    return thumbnail
  }

  func item(_ id: String) throws -> Entry {
    try store.item(id)
  }

  private func isFirst(_ id: String) -> Bool {
    let first = try? store.queue.read { db in
      try UUID.fetchOne(
        db, sql: "SELECT id FROM clips ORDER BY pinned DESC, copied DESC, seq DESC LIMIT 1")
    }
    return first?.uuidString == id
  }

  /// Async preview completion only needs the archive identity, never a second media decode.
  func isCurrent(_ entry: Entry, firstOnly: Bool = false) -> Bool {
    if firstOnly && !isFirst(entry.id) { return false }
    let copied = try? store.queue.read { db in
      try Double.fetchOne(
        db, sql: "SELECT copied FROM clips WHERE id=?", arguments: [UUID(uuidString: entry.id)])
    }
    return copied == entry.copiedAt
  }

  func picture(_ id: String, firstOnly: Bool) -> Entry? {
    if firstOnly && !isFirst(id) { return nil }
    guard let entry = try? item(id), entry.kind == .image || entry.filePreview != nil else {
      return nil
    }
    return entry
  }

  /// A late cover cannot restore a deleted record or evict unrelated data.
  func storeCover(_ png: Data, for entry: Entry) throws -> Bool {
    guard !Task.isCancelled, preferences.enabled, preferences.recordingCovers,
      preferences.fileSnapshots, entry.kind == .file, entry.files.count == 1,
      var current = try? item(entry.id), current.copiedAt == entry.copiedAt,
      current.filePreview == nil, ClipboardCapture.validFilePreview(png),
      try preferences.permitsBytes(usage().bytes + png.count)
    else { return false }
    current.filePreview = png
    try store.replace(
      current, content: ClipboardStore.Content(current),
      key: ClipboardStore.fingerprint(current), preferences: preferences)
    try committed()
    return true
  }

  func pin(_ id: String) throws {
    try store.queue.write { db in
      try db.execute(
        sql: "UPDATE clips SET pinned=1-pinned WHERE id=?", arguments: [UUID(uuidString: id)])
      guard db.changesCount == 1 else { throw CocoaError(.fileReadNoSuchFile) }
    }
    revision += 1
  }

  func remove(_ id: String) throws {
    try store.queue.write { db in
      try db.execute(sql: "DELETE FROM clips WHERE id=?", arguments: [UUID(uuidString: id)])
      guard db.changesCount == 1 else { throw CocoaError(.fileReadNoSuchFile) }
    }
    try committed()
  }

  func cachedIcon(for host: String) -> Data? {
    sites[host]
  }

  func storeIcon(_ png: Data, for host: String, id: String) {
    guard !Task.isCancelled, preferences.siteIcons, (try? item(id)) != nil else { return }
    sites.insert(png, for: host, id: id, in: folder)
  }

  func clear() throws {
    let store = try store
    try store.queue.write { db in
      try ClipboardStore.replaceIndex(db) { try db.execute(sql: "DELETE FROM clips") }
    }
    sites.clear(in: folder)
    thumbnails.removeAllObjects()
    try committed()
    try store.queue.vacuum()
  }

  private func committed() throws {
    revision += 1
    let store = try store
    try store.cleanFiles { id in thumbnails.removeObject(forKey: id as NSString) }
    if preferences.siteIcons {
      let owners = sites.recordIDs
      if !owners.isEmpty {
        let live = try store.queue.read { db in
          let ids = owners.compactMap(UUID.init(uuidString:))
          return try SQLRequest<UUID>(literal: "SELECT id FROM clips WHERE id IN \(ids)").fetchSet(
            db
          ).map(\.uuidString)
        }
        sites.remove(owners.subtracting(live), in: folder)
      }
    }
  }

  @discardableResult
  func prune() throws -> Bool {
    guard let backing, preferences.days > 0 || preferences.maxItems > 0 || preferences.maxMiB > 0
    else { return false }
    let prefs = preferences
    let removed = try backing.queue.write { try ClipboardStore.trim($0, prefs) }
    guard removed > 0 else { return false }
    try committed()
    return true
  }

  /// Leave a small reserve for subsequent copies. Reclaim larger batches on
  /// the maintenance tick, away from the pasteboard and interactive searches.
  func maintain() throws -> Bool {
    let removed = try prune()
    if let backing {
      let free = try backing.queue.read { try Int.fetchOne($0, sql: "PRAGMA freelist_count") }
      if let free, free >= 64 {
        try backing.queue.writeWithoutTransaction {
          try $0.execute(sql: "PRAGMA incremental_vacuum(256)")
        }
      }
    }
    return removed
  }

  func append(_ captured: ClipboardCapture) throws -> Entry? {
    guard preferences.enabled,
      !preferences.excluded.contains(where: { $0.bundleId == captured.bundleId }),
      var entry = captured.entry(fileSnapshots: preferences.fileSnapshots), entry.isValid
    else { return nil }
    let store = try store
    let key = ClipboardStore.fingerprint(entry)
    let previous = try store.previous(key)
    if let previous {
      entry.id = previous.id.uuidString
      entry.pinned = previous.pinned
      if try store.refresh(previous, with: entry, preferences: preferences) {
        try committed()
        return entry
      }
    }
    let usage = try usage()
    let reserved = usage.pinnedBytes - (entry.pinned ? previous?.bytes ?? 0 : 0)
    var content = try ClipboardStore.Content(entry)
    if entry.filePreview != nil, !preferences.permitsBytes(reserved + content.bytes) {
      entry.filePreview = nil
      content = try ClipboardStore.Content(entry)
    }
    guard preferences.permitsBytes(reserved + content.bytes),
      entry.pinned || preferences.permitsCount(usage.pinned + 1)
    else { return nil }
    try store.replace(
      entry, content: content, key: key, preferences: preferences,
      reusingImage: entry.kind == .image ? previous?.media : nil)
    try committed()
    return entry
  }
}
