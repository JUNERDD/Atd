import AICore
import Foundation
import GRDB

nonisolated extension ClipboardStore {
  nonisolated struct Usage: FetchableRecord, Decodable, Sendable {
    let total: Int
    let pinned: Int
    let bytes: Int
    let pinnedBytes: Int

    static let empty = Self(total: 0, pinned: 0, bytes: 0, pinnedBytes: 0)

    static func read(_ db: Database) throws -> Self {
      guard let usage = try Self.fetchOne(db, sql: "SELECT * FROM usage") else {
        throw CocoaError(.fileReadCorruptFile)
      }
      return usage
    }
  }

  /// Both previews and commits use the same oldest-first walk. Unrestricted history
  /// and ordinary appends below all configured limits never scan the archive.
  static func removalCount(_ db: Database, _ prefs: Preferences) throws -> Int {
    let usage = try Usage.read(db)
    var remaining = usage.bytes
    var count = 0
    let cutoff = prefs.cutoff
    if cutoff == 0, prefs.permitsBytes(remaining), prefs.permitsCount(usage.total) { return 0 }
    let rows = try Row.fetchCursor(
      db,
      sql: """
        SELECT copied, bytes FROM clips WHERE pinned=0 ORDER BY copied, seq
        """)
    while let row = try rows.next() {
      let copied: Double = row["copied"]
      if copied >= cutoff, prefs.permitsBytes(remaining), prefs.permitsCount(usage.total - count) {
        break
      }
      let bytes: Int = row["bytes"]
      remaining -= bytes
      count += 1
    }
    return count
  }

  @discardableResult
  static func trim(_ db: Database, _ prefs: Preferences) throws -> Int {
    let count = try removalCount(db, prefs)
    try remove(count, db)
    return count
  }

  static func remove(_ count: Int, _ db: Database) throws {
    guard count > 0 else { return }
    let delete = {
      try db.execute(
        sql: """
          DELETE FROM clips WHERE seq IN
          (SELECT seq FROM clips WHERE pinned=0 ORDER BY copied, seq LIMIT ?)
          """, arguments: [count])
    }
    if count >= 256, try count * 2 >= Usage.read(db).total {
      try replaceIndex(db, deleting: delete)
    } else {
      try delete()
    }
  }

  nonisolated struct Page: Sendable {
    let records: [ClipsStateResult.Record]
    let matched: Int
    let locatedIndex: Int?
    let revision: Int
    let usage: Usage
  }

  nonisolated struct Previous: FetchableRecord, Decodable {
    let id: UUID
    let source: String
    let pinned: Bool
    let bytes: Int
    let media: String?
  }

  func previous(_ key: Data) throws -> Previous? {
    try queue.read { db in
      try Previous.fetchOne(
        db,
        sql:
          "SELECT id,source,pinned,bytes,media FROM clips WHERE fingerprint=? ORDER BY copied DESC LIMIT 1",
        arguments: [key])
    }
  }

  /// A byte-identical copy from the same source does not change its search
  /// terms or payload. File references may come with a different snapshot.
  func refresh(_ previous: Previous, with entry: Entry, preferences: Preferences) throws -> Bool {
    guard entry.kind != .file, previous.source.utf8.elementsEqual(entry.source.utf8) else {
      return false
    }
    if entry.kind == .image {
      guard let name = previous.media,
        FileManager.default.fileExists(atPath: try mediaURL(name).path)
      else { return false }
    }
    try queue.write { db in
      try db.execute(
        sql: "UPDATE clips SET copied=?, bundle=? WHERE id=?",
        arguments: [entry.copiedAt, entry.sourceBundleId, previous.id])
      try Self.trim(db, preferences)
    }
    return true
  }
}
