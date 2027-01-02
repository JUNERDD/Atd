import AICore
import Foundation

extension ClipboardArchive {
  nonisolated struct Entry: Codable, Sendable {
    var id = UUID().uuidString
    var copiedAt = Date.now.timeIntervalSince1970 * 1000
    var pinned = false
    let source: String
    // Older archives only have the localized application name.
    let sourceBundleId: String?
    let kind: ClipsStateResult.Record.Kind
    let text: String
    var details: ClipsStateResult.Record.Details?
    var image: Data?
    /// Display-sized PNG for the right pane. Older entries and images that
    /// already fit the pane need no second copy in the archive.
    var picturePreview: Data?
    var thumbnail: String?
    var width: Int?
    var height: Int?
    var files: [URL] = []
    // Never part of the history list payload or an image for copy, paste or attachment.
    var filePreview: Data?

    var isValid: Bool {
      if let sourceBundleId, !(1...255).contains(sourceBundleId.utf16.count) { return false }
      guard UUID(uuidString: id) != nil, copiedAt.isFinite, copiedAt > 0,
        copiedAt < 8_640_000_000_000_000, source.utf16.count <= 255,
        text.utf16.count <= 100_000
      else { return false }
      if kind == .file {
        return image == nil && thumbnail == nil && !files.isEmpty && files.count <= 10
          && files.allSatisfy(ClipboardCapture.localFile)
          && files.map(\.path).joined(separator: "\n") == text
      }
      guard files.isEmpty, filePreview == nil else { return false }
      if kind == .image {
        return text.isEmpty && image != nil && (image?.count ?? 0) <= 8 * 1024 * 1024
          && (thumbnail?.utf8.count ?? 0) <= 32768 && width != nil && height != nil
      }
      return image == nil && !text.isEmpty
    }

    var record: ClipsStateResult.Record {
      .init(
        id: id, kind: kind, source: source, sourceBundleId: sourceBundleId,
        copiedAt: copiedAt, pinned: pinned,
        text: text, thumbnail: thumbnail, width: width, height: height,
        hasSnapshot: filePreview == nil ? nil : true, details: details,
        filePaths: kind == .file ? files.map(\.path) : nil)
    }

    var bytes: Int {
      let payload = (image?.count ?? 0) + (filePreview?.count ?? 0) + (picturePreview?.count ?? 0)
      return payload + text.utf8.count + (thumbnail?.utf8.count ?? 0)
    }
  }
}

extension ClipboardArchive.Entry {
  /// Locale-independent facts travel with the record. Formatting and translated
  /// labels still belong to the renderer, including after a language change.
  nonisolated mutating func prepareDetails() {
    guard details == nil else { return }
    var characters: Int?
    var words: Int?
    var lines: Int?
    var host: String?
    var domain: String?
    var rgb: String?
    switch kind {
    case .text:
      characters = text.count
      var count = 0
      text.enumerateSubstrings(in: text.startIndex..., options: .byWords) { part, _, _, _ in
        // Foundation can emit separator tokens between CJK and Latin runs.
        if part?.rangeOfCharacter(from: .alphanumerics) != nil { count += 1 }
      }
      words = count
    case .code:
      lines = 1 + text.utf8.count(where: { $0 == 10 })
    case .link:
      let link = text.trimmingCharacters(in: .whitespacesAndNewlines)
      guard let url = URL(string: link, encodingInvalidCharacters: false),
        let name = url.host?.lowercased(), name.utf16.count <= 1024
      else { return }
      domain = name
      let defaultPort = url.scheme?.lowercased() == "https" ? 443 : 80
      let label = url.port.flatMap { $0 == defaultPort ? nil : "\(name):\($0)" } ?? name
      host = label.utf16.count <= 1024 ? label : name
    case .color:
      let digits = text.trimmingCharacters(in: .whitespacesAndNewlines).dropFirst()
      let expanded = digits.count <= 4 ? digits.map { "\($0)\($0)" }.joined() : String(digits)
      guard let value = UInt32(expanded.prefix(6), radix: 16) else { return }
      rgb = "\(value >> 16), \((value >> 8) & 255), \(value & 255)"
    case .file, .image: return
    }
    details = .init(
      characters: characters, words: words, lines: lines, host: host, domain: domain, rgb: rgb)
  }
}
