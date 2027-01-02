import AICore
import Foundation
import GRDB

nonisolated extension ClipboardStore {
  /// The archive actor owns one live ordering. Ordinary browsing needs only
  /// boundary keys. Filtered searches page through SQLite’s temporary row IDs.
  nonisolated struct Pages {
    private static let pageSize = 32
    private var query = ""
    private var filter = ClipsStateParams.Filter.all
    private var count: Int?
    private var anchors: [Anchor] = []

    private struct Anchor {
      let position: Int
      let pinned: Int
      let copied: Double
      let seq: Int64

      init(_ row: Row, at position: Int) {
        self.position = position
        pinned = row["pinned"]
        copied = row["copied"]
        seq = row["seq"]
      }

      var key: SQL { "(\(pinned), \(copied), \(seq))" }
    }

    private var searching = false

    mutating func read(
      _ params: ClipsStateParams, revision: Int, queue: DatabaseQueue
    ) throws -> Page {
      if params.filter != filter || params.query != query || count == nil {
        let search = Search(params.query)
        if !search.terms.isEmpty {
          let hits = try queue.write { try search.populate($0, filter: params.filter) }
          self = Pages()
          searching = true
          count = hits
        } else {
          if searching { try queue.write { try $0.execute(sql: "DELETE FROM temp.matches") } }
          self = Pages()
        }
        filter = params.filter
        query = params.query
      }
      return try queue.read { db in
        try page(params, revision: revision, db: db)
      }
    }

    private mutating func page(
      _ params: ClipsStateParams, revision: Int, db: Database
    ) throws -> Page {
      let usage = try Usage.read(db)
      let selection: SQL = " FROM clips WHERE \(ClipboardStore.filter(filter))"
      let matched: Int
      if let count {
        matched = count
      } else if filter == .all || filter == .pinned {
        matched = filter == .all ? usage.total : usage.pinned
      } else {
        matched =
          try SQLRequest<Int>(
            literal: "SELECT count(*)\(selection)"
          ).fetchOne(db) ?? 0
      }
      count = matched
      let locatedIndex = try params.locateId.flatMap {
        try locate($0, selection: selection, db: db)
      }
      let offset = locatedIndex.map { $0 / Self.pageSize * Self.pageSize } ?? params.offset
      let rows: [Row]
      if offset >= matched {
        rows = []
      } else if searching {
        rows = try Row.fetchAll(
          db,
          sql: """
            SELECT clips.* FROM temp.matches m JOIN clips ON clips.seq=m.seq
            WHERE m.rowid>? ORDER BY m.rowid LIMIT ?
            """, arguments: [offset, Self.pageSize])
      } else {
        rows = try window(
          db, selection: selection, start: offset,
          size: min(Self.pageSize, matched - offset), matched: matched)
        if let first = rows.first, let last = rows.last {
          let end = offset + rows.count - 1
          anchors.removeAll { $0.position == offset || $0.position == end }
          anchors.append(Anchor(first, at: offset))
          if rows.count > 1 { anchors.append(Anchor(last, at: end)) }
          if anchors.count > 128 { anchors.removeFirst(anchors.count - 128) }
        }
      }
      return Page(
        records: try rows.map(ClipboardStore.summary), matched: matched,
        locatedIndex: locatedIndex, revision: revision, usage: usage)
    }

    /// Resolve selection in the same read as the returned page. A record that
    /// no longer matches must be distinguishable from the new first result.
    private func locate(_ id: String, selection: SQL, db: Database) throws -> Int? {
      guard let uuid = UUID(uuidString: id) else { return nil }
      if searching {
        return try Int.fetchOne(
          db,
          sql: "SELECT rowid-1 FROM temp.matches WHERE seq=(SELECT seq FROM clips WHERE id=?)",
          arguments: [uuid])
      }
      return try SQLRequest<Int>(
        literal: """
          SELECT (SELECT count(*)\(selection)
            AND (pinned,copied,seq) > (target.pinned,target.copied,target.seq))
          FROM clips target WHERE target.id=\(uuid) AND \(ClipboardStore.filter(filter))
          """
      ).fetchOne(db)
    }

    private func window(
      _ db: Database, selection: SQL, start: Int, size: Int, matched: Int
    ) throws -> [Row] {
      // Sequential pages seek directly from the last tuple, including ties and
      // the pinned/unpinned boundary. Random jumps start at the closest known edge.
      let end = start + size
      var reverse = start > matched - end
      var skip = min(start, matched - end)
      var pivot: Anchor?
      for anchor in anchors {
        let previous = anchor.position < start
        if !previous && anchor.position < end { continue }
        let distance = previous ? start - anchor.position - 1 : anchor.position - end
        if distance < skip {
          pivot = anchor
          reverse = !previous
          skip = distance
        }
      }
      var sql: SQL = "SELECT clips.*\(selection)"
      if let pivot {
        sql +=
          reverse
          ? " AND (pinned,copied,seq) > \(pivot.key)"
          : " AND (pinned,copied,seq) < \(pivot.key)"
      }
      sql +=
        reverse
        ? " ORDER BY pinned ASC, copied ASC, seq ASC"
        : " ORDER BY pinned DESC, copied DESC, seq DESC"
      sql += " LIMIT \(size)"
      if skip > 0 { sql += " OFFSET \(skip)" }
      let rows = try SQLRequest<Row>(literal: sql).fetchAll(db)
      return reverse ? Array(rows.reversed()) : rows
    }
  }
}
