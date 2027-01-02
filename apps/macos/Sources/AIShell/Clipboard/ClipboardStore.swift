import AICore
import CryptoKit
import Foundation
import GRDB

/// SQLite owns membership, ordering, search and cleanup policy. The media files are
/// immutable so a failed transaction can never overwrite a previous copy's picture.
nonisolated struct ClipboardStore {
  typealias Entry = ClipboardArchive.Entry
  typealias Preferences = ClipboardArchive.Preferences
  let folder: URL
  let queue: DatabaseQueue

  init(folder: URL) throws {
    self.folder = folder
    let manager = FileManager.default
    try manager.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    var directory = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
    let path = folder.appending(path: "clipboard.sqlite").path
    var configuration = Configuration()
    configuration.busyMode = .timeout(1)
    configuration.prepareDatabase { db in
      try db.execute(
        sql: """
          PRAGMA page_size = 16384;
          PRAGMA auto_vacuum = INCREMENTAL;
          PRAGMA secure_delete = ON;
          CREATE TEMP TABLE matches(seq INTEGER NOT NULL);
          """)
      db.add(tokenizer: ClipboardTokenizer.self)
      db.add(function: Self.searchBody)
    }
    queue = try DatabaseQueue(path: path, configuration: configuration)
    try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
    var migrator = DatabaseMigrator()
    migrator.registerMigration("archive") { db in
      try db.execute(
        sql: """
          CREATE TABLE preferences (id INTEGER PRIMARY KEY CHECK(id=1), data BLOB NOT NULL);
          CREATE TABLE clips (
            seq INTEGER PRIMARY KEY, id BLOB NOT NULL UNIQUE, kind TEXT NOT NULL,
            copied REAL NOT NULL, pinned INTEGER NOT NULL, bytes INTEGER NOT NULL,
            fingerprint BLOB NOT NULL, source TEXT NOT NULL, bundle TEXT, title TEXT NOT NULL,
            width INTEGER, height INTEGER, media TEXT, originalSize INTEGER
          );
          CREATE TABLE contents (
            seq INTEGER PRIMARY KEY REFERENCES clips(seq) ON DELETE CASCADE,
            payload BLOB NOT NULL
          );
          CREATE INDEX identityIndex ON clips(fingerprint);
          CREATE INDEX timeIndex ON clips(pinned DESC, copied DESC, seq DESC);
          CREATE INDEX typeIndex ON clips(kind, pinned DESC, copied DESC, seq DESC);
          CREATE TABLE usage (total INTEGER, pinned INTEGER, bytes INTEGER, pinnedBytes INTEGER);
          INSERT INTO usage VALUES (0, 0, 0, 0);
          CREATE TABLE discarded (path TEXT PRIMARY KEY NOT NULL, owner BLOB);
          CREATE VIEW searchInput AS
            SELECT seq, clip_body(kind,source,title,payload,originalSize) AS body
            FROM clips LEFT JOIN contents USING(seq);
          CREATE VIRTUAL TABLE search USING fts5(body, content='searchInput', content_rowid='seq',
            tokenize='clipgram', detail=none, columnsize=0);
          INSERT INTO search(search, rank) VALUES('secure-delete', 1);
          CREATE TRIGGER added AFTER INSERT ON clips BEGIN
            UPDATE usage SET total=total+1, pinned=pinned+new.pinned,
              bytes=bytes+new.bytes, pinnedBytes=pinnedBytes+new.bytes*new.pinned;
          END;
          CREATE TRIGGER toggled AFTER UPDATE OF pinned ON clips BEGIN
            UPDATE usage SET pinned=pinned+new.pinned-old.pinned,
              pinnedBytes=pinnedBytes+new.bytes*(new.pinned-old.pinned);
          END;
          CREATE TRIGGER removed AFTER DELETE ON clips BEGIN
            INSERT INTO discarded SELECT old.media,old.id WHERE old.media IS NOT NULL;
            UPDATE usage SET total=total-1, pinned=pinned-old.pinned,
              bytes=bytes-old.bytes, pinnedBytes=pinnedBytes-old.bytes*old.pinned;
          END;
          """)
      try Self.enableSearchDeletion(db)
      try Self.save(Preferences(), db)
    }
    try migrator.migrate(queue)
    try cleanFiles()
  }

  static func save(_ prefs: Preferences, _ db: Database) throws {
    let data = try PropertyListEncoder().encode(prefs)
    try db.execute(sql: "INSERT OR REPLACE INTO preferences VALUES(1,?)", arguments: [data])
  }

  func preferences() throws -> Preferences {
    try queue.read { db in
      guard let data = try Data.fetchOne(db, sql: "SELECT data FROM preferences") else {
        throw CocoaError(.fileReadCorruptFile)
      }
      let result = try PropertyListDecoder().decode(Preferences.self, from: data)
      guard result.isValid else { throw CocoaError(.fileReadCorruptFile) }
      return result
    }
  }

  /// Use indexed content identities instead of decoding all previous pictures to deduplicate.
  static func fingerprint(_ item: Entry) -> Data {
    var hash = SHA256()
    hash.update(data: Data(item.kind.rawValue.utf8))
    hash.update(data: Data(item.text.utf8))
    for file in item.files {
      hash.update(data: Data([0]))
      hash.update(data: file.dataRepresentation)
    }
    if let image = item.image { hash.update(data: image) }
    return Data(hash.finalize())
  }

  func mediaURL(_ name: String) throws -> URL {
    guard name.dropFirst(36) == ".png",
      UUID(uuidString: String(name.prefix(36))) != nil
    else { throw CocoaError(.fileReadCorruptFile) }
    return folder.appending(path: name)
  }

  /// Keep enough space for an atomic write and SQLite's rollback journal. A low-space
  /// failure pauses recording through the normal storage error path, never by pruning.
  private func checkSpace(for bytes: Int) throws {
    let volume = try folder.resourceValues(forKeys: [.volumeAvailableCapacityKey])
    if let available = volume.volumeAvailableCapacity, available < bytes + 16 * 1024 * 1024 {
      throw CocoaError(.fileWriteOutOfSpace)
    }
  }

  /// Journal the new name before publishing a file. A crash leaves either a referenced
  /// file or a pending deletion. The original stays reachable until the transaction commits.
  func replace(
    _ entry: Entry, content: Content, key: Data, preferences: Preferences,
    reusingImage: String? = nil
  ) throws {
    var name = reusingImage
    if let old = name, !FileManager.default.fileExists(atPath: try mediaURL(old).path) {
      name = nil
    }
    try checkSpace(for: name == nil ? content.bytes : 0)
    if name == nil, let png = entry.image ?? entry.filePreview {
      let file = UUID().uuidString + ".png"
      try queue.write {
        try $0.execute(sql: "INSERT INTO discarded(path) VALUES (?)", arguments: [file])
      }
      let url = try mediaURL(file)
      try png.write(to: url, options: .atomic)
      try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
      name = file
    }
    try queue.write { db in
      try db.execute(sql: "DELETE FROM clips WHERE id=?", arguments: [UUID(uuidString: entry.id)])
      // A repeated image keeps its immutable bytes. The delete trigger retired the
      // previous name above, so reclaim it in this same transaction.
      if let name { try db.execute(sql: "DELETE FROM discarded WHERE path=?", arguments: [name]) }
      try Self.insert(entry, content: content, key: key, media: name, in: db)
      try Self.trim(db, preferences)
    }
  }

  func cleanFiles(evict: (String) -> Void = { _ in }) throws {
    while true {
      let rows = try queue.read {
        try Row.fetchAll($0, sql: "SELECT path,owner FROM discarded LIMIT 128")
      }
      let names: [String] = rows.map { $0["path"] }
      for row in rows {
        if let id: UUID = row["owner"] { evict(id.uuidString) }
      }
      if names.isEmpty { return }
      for name in names {
        let url = try mediaURL(name)
        do { try FileManager.default.removeItem(at: url) } catch CocoaError.fileNoSuchFile {
          continue
        }
      }
      try queue.write { db in
        try db.execute(literal: "DELETE FROM discarded WHERE path IN \(names)")
      }
    }
  }
}
