import AICore
import Foundation
import GRDB

nonisolated extension ClipboardStore {
  static func folded(_ text: String) -> String {
    // URLs and code often need only ASCII case folding. Compare encoded
    // lengths to avoid traversing a large Swift String one character at a time.
    let normalized =
      text.utf8.count == text.utf16.count
      ? text.lowercased()
      : text.folding(
        options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
        locale: Locale(identifier: "en_US_POSIX"))
    return normalized.replacingOccurrences(of: "\0", with: " ", options: .literal)
  }

  static func searchable(
    text: String, source: String, kind: ClipsStateResult.Record.Kind, title: String
  ) -> String {
    let label =
      switch kind {
      case .text: "text 文本"
      case .file: "file 文件"
      case .image: "image 图片 \(title)"
      case .link: "link 链接"
      case .code: "code 代码"
      case .color: "color 颜色"
      }
    return [folded(text), folded(source), label].joined(separator: "\n")
  }

  /// External FTS content is a view of the original, never a stored text copy.
  /// Reads of this function are limited to uncertain hits, deletion and rebuilds.
  static let searchBody = DatabaseFunction("clip_body", argumentCount: 5, pure: true) { values in
    guard let type = String.fromDatabaseValue(values[0]),
      let kind = ClipsStateResult.Record.Kind(rawValue: type),
      let source = String.fromDatabaseValue(values[1]),
      let title = String.fromDatabaseValue(values[2])
    else { throw CocoaError(.fileReadCorruptFile) }
    let content = try Content.decode(
      kind: kind, title: title, data: Data.fromDatabaseValue(values[3]),
      size: Int.fromDatabaseValue(values[4]))
    return searchable(text: content.text, source: source, kind: kind, title: title)
  }

  static func enableSearchDeletion(_ db: Database) throws {
    // The payload must still be available when FTS removes its postings.
    try db.execute(
      sql: """
        CREATE TRIGGER unindexClip BEFORE DELETE ON clips BEGIN
          INSERT INTO search(search,rowid,body)
            SELECT 'delete',seq,body FROM searchInput WHERE seq=old.seq;
        END;
        """)
  }

  /// Rebuild from the survivors for large reductions. Removing thousands of
  /// postings one at a time would repeatedly decode data about to be deleted.
  static func replaceIndex(_ db: Database, deleting remove: () throws -> Void) throws {
    try db.execute(
      sql: """
        DROP TRIGGER unindexClip;
        INSERT INTO search(search) VALUES('delete-all');
        DELETE FROM temp.matches;
        """)
    try remove()
    if try Usage.read(db).total > 0 {
      try db.execute(sql: "INSERT INTO search(search) VALUES('rebuild')")
    }
    try enableSearchDeletion(db)
  }

  static func filter(_ filter: ClipsStateParams.Filter) -> SQL {
    switch filter {
    case .all: "1"
    case .pinned: "pinned=1"
    default: "kind=\(filter.rawValue)"
    }
  }

  nonisolated struct Search {
    let terms: [String]
    init(_ query: String) {
      let words = ClipboardStore.folded(query).unicodeScalars.split(whereSeparator: {
        $0.properties.isWhitespace
      })
      terms = Array(Set(words.map(String.init))).sorted()
    }

    private static func quote(_ term: String) -> String {
      "\"" + term.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }

    private static func token(_ term: String) -> String {
      let prefix =
        term.unicodeScalars.count > 1
        && term.unicodeScalars.allSatisfy { $0.properties.isAlphabetic }
      return quote(term) + (prefix ? "*" : "")
    }

    /// A short term always matches directly. For longer ones, require spans
    /// from the term, then verify order and adjacency unless a word prefix proves
    /// the match. Bound the FTS expression even for a long pasted query.
    private func predicate() -> SQL {
      var grams = Set<String>()
      var proofs = [String]()
      var verify = [String]()
      let limit = 32
      for term in terms {
        let scalars = term.unicodeScalars
        let letters = scalars.allSatisfy { $0.properties.isAlphabetic }
        let width = letters ? 3 : 2
        if scalars.count <= width, grams.count < limit {
          grams.insert(term)
          proofs.append(Self.token(term))
          continue
        }
        verify.append(term)
        guard grams.count < limit else { continue }
        if letters && scalars.count <= ClipboardTokenizer.wordLimit {
          proofs.append(Self.token(term))
        }
        for i in scalars.indices.dropLast(width - 1) {
          grams.insert(String(scalars[i...].prefix(width)))
          if grams.count == limit { break }
        }
      }
      let candidates = grams.map(Self.token).joined(separator: " AND ")
      var condition: SQL = "search MATCH \(candidates)"
      if verify.isEmpty { return condition }
      var confirmed: [SQL] = []
      if proofs.count == terms.count {
        let exact = proofs.joined(separator: " AND ")
        confirmed.append("clips.seq IN (SELECT rowid FROM search WHERE search MATCH \(exact))")
      }
      // A verbatim ASCII hit in the first line also proves a match. File
      // titles can join several names and aren't a literal slice of the body.
      if verify.allSatisfy({ $0.utf8.allSatisfy { $0 < 128 } }) {
        let visible = verify.map { term -> SQL in "instr(title,\(term))>0" }
        confirmed.append("(kind!='file' AND \(visible.joined(separator: " AND ")))")
      }
      let checks = verify.map { term -> SQL in "instr(body,\(term))>0" }
      let matches: SQL =
        "(SELECT \(checks.joined(separator: " AND ")) FROM searchInput WHERE seq=clips.seq)"
      if confirmed.isEmpty { return "\(condition) AND \(matches)" }
      condition +=
        " AND CASE WHEN \(confirmed.joined(separator: " OR ")) THEN 1 ELSE \(matches) END"
      return condition
    }

    /// Keep only ordered row IDs for the active query. A second page or a jump
    /// to the end should never repeat substring verification or ranking work.
    func populate(_ db: Database, filter: ClipsStateParams.Filter) throws -> Int {
      try db.execute(sql: "DELETE FROM temp.matches")
      try db.execute(
        literal: """
          INSERT INTO temp.matches(seq)
            SELECT clips.seq FROM search JOIN clips ON clips.seq=search.rowid
            WHERE \(ClipboardStore.filter(filter)) AND \(predicate())
            ORDER BY pinned DESC, copied DESC, clips.seq DESC
          """)
      return db.changesCount
    }
  }
}
