import AICore
import Compression
import Foundation
import GRDB

nonisolated extension ClipboardStore {
  /// Images have no text payload. One-line text can reuse its exact title, and file URLs
  /// have a lossless representation so a newline in a filename never becomes a separator.
  nonisolated struct Content {
    let title: String
    let payload: Data?
    let originalSize: Int?
    let bytes: Int

    init(_ item: Entry) throws {
      title = item.title
      let raw = Data(item.text.utf8)
      if !item.files.isEmpty {
        payload = try PropertyListEncoder().encode(item.files)
        originalSize = 0
      } else if item.kind == .image
        || (item.text.utf8.elementsEqual(title.utf8) && !raw.contains(0))
      {
        payload = nil
        originalSize = nil
      } else if raw.count >= 1024,
        let compressed = try? (raw as NSData).compressed(using: .lzfse) as Data,
        compressed.count + 8 <= raw.count * 9 / 10
      {
        payload = compressed
        originalSize = raw.count
      } else {
        payload = raw
        originalSize = 0
      }
      let textSize = item.files.isEmpty ? payload?.count ?? raw.count : raw.count
      bytes = textSize + (item.image?.count ?? 0) + (item.filePreview?.count ?? 0)
    }

    static func decode(kind: ClipsStateResult.Record.Kind, title: String, data: Data?, size: Int?)
      throws -> (text: String, files: [URL])
    {
      guard let size else {
        guard data == nil, kind != .file else { throw CocoaError(.fileReadCorruptFile) }
        return (kind == .image ? "" : title, [])
      }
      guard let data else { throw CocoaError(.fileReadCorruptFile) }
      if kind == .file {
        let files = try PropertyListDecoder().decode([URL].self, from: data)
        return (files.map(\.path).joined(separator: "\n"), files)
      }
      let raw: Data
      if size == 0 {
        raw = data
      } else {
        // Limit output by the capture contract. The extra byte distinguishes a full
        // decode from a stream that filled the buffer but would produce more data.
        guard (1024...300_000).contains(size), !data.isEmpty, data.count < size else {
          throw CocoaError(.fileReadCorruptFile)
        }
        var buffer = Data(count: size + 1)
        let written = buffer.withUnsafeMutableBytes { dst in
          data.withUnsafeBytes { src in
            compression_decode_buffer(
              dst.bindMemory(to: UInt8.self).baseAddress!, dst.count,
              src.bindMemory(to: UInt8.self).baseAddress!, src.count, nil, COMPRESSION_LZFSE)
          }
        }
        guard written == size else { throw CocoaError(.fileReadCorruptFile) }
        raw = buffer.prefix(size)
      }
      guard let value = String(data: raw, encoding: .utf8), value.utf16.count <= 100_000 else {
        throw CocoaError(.fileReadCorruptFile)
      }
      return (value, [])
    }
  }

  static func summary(_ row: Row) throws -> ClipsStateResult.Record {
    guard let kind = ClipsStateResult.Record.Kind(rawValue: row["kind"]) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    return .init(
      id: (row["id"] as UUID).uuidString, kind: kind, source: row["source"],
      sourceBundleId: row["bundle"],
      copiedAt: row["copied"], pinned: row["pinned"], title: row["title"],
      width: row["width"], height: row["height"],
      hasSnapshot: kind == .file && (row["media"] as String?) != nil ? true : nil)
  }

  func item(_ id: String, includeMedia: Bool = true) throws -> Entry {
    try queue.read { db in
      guard
        let row = try Row.fetchOne(
          db,
          sql: """
            SELECT clips.*, contents.payload
            FROM clips LEFT JOIN contents USING(seq) WHERE id=?
            """, arguments: [UUID(uuidString: id)])
      else { throw CocoaError(.fileReadNoSuchFile) }
      let summary = try Self.summary(row)
      let body = try Content.decode(
        kind: summary.kind, title: summary.title, data: row["payload"], size: row["originalSize"])
      var entry = Entry(
        id: id, copiedAt: summary.copiedAt, pinned: summary.pinned, source: summary.source,
        sourceBundleId: summary.sourceBundleId, kind: summary.kind,
        text: body.text,
        width: summary.width, height: summary.height, files: body.files)
      if includeMedia, let name: String = row["media"] {
        if entry.kind == .image {
          entry.image = try Data(contentsOf: mediaURL(name), options: .mappedIfSafe)
        } else if entry.kind == .file, body.files.count == 1,
          let png = try? Data(contentsOf: mediaURL(name), options: .mappedIfSafe),
          ClipboardCapture.validFilePreview(png)
        {
          // A missing snapshot must never prevent delivery of the file reference.
          entry.filePreview = png
        }
      }
      guard (!includeMedia && entry.kind == .image) || entry.isValid else {
        throw CocoaError(.fileReadCorruptFile)
      }
      return entry
    }
  }

  static func insert(
    _ entry: Entry, content: Content, key: Data, media: String?, in db: Database
  ) throws {
    guard let uuid = UUID(uuidString: entry.id) else {
      throw CocoaError(.validationMissingMandatoryProperty)
    }
    try db.execute(
      sql: """
        INSERT INTO clips(id,kind,copied,pinned,bytes,fingerprint,source,bundle,title,width,height,media,originalSize)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        """,
      arguments: [
        uuid, entry.kind.rawValue, entry.copiedAt, entry.pinned, content.bytes, key,
        entry.source, entry.sourceBundleId, content.title, entry.width, entry.height, media,
        content.originalSize,
      ])
    let seq = db.lastInsertedRowID
    if let payload = content.payload {
      try db.execute(
        sql: "INSERT INTO contents(seq,payload) VALUES(?,?)", arguments: [seq, payload])
    }
    try db.execute(
      sql: "INSERT INTO search(rowid,body) VALUES(?,?)",
      arguments: [
        seq,
        searchable(text: entry.text, source: entry.source, kind: entry.kind, title: content.title),
      ])
  }
}
