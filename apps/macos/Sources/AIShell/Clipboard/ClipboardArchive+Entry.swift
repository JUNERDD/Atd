import AICore
import Foundation

extension ClipboardArchive {
  nonisolated struct Entry: Sendable {
    var id = UUID().uuidString
    var copiedAt = Date.now.timeIntervalSince1970 * 1000
    var pinned = false
    let source: String
    let sourceBundleId: String?
    let kind: ClipsStateResult.Record.Kind
    let text: String
    var image: Data?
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
        return image == nil && !files.isEmpty && files.count <= 10
          && files.allSatisfy(ClipboardCapture.localFile)
          && files.map(\.path).joined(separator: "\n") == text
      }
      guard files.isEmpty, filePreview == nil else { return false }
      if kind == .image {
        return text.isEmpty && image != nil && (image?.count ?? 0) <= 8 * 1024 * 1024
          && width != nil && height != nil
      }
      return image == nil && !text.isEmpty
    }

    /// Keep the exact payload independent of this label, including image dimensions
    /// that are searchable but never part of the pasted content.
    var title: String {
      if kind == .image, let width, let height { return "\(width) × \(height)" }
      let value: String
      if kind == .file {
        value = files.map { $0.lastPathComponent.isEmpty ? $0.path : $0.lastPathComponent }
          .joined(separator: ", ")
      } else {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        value = String(trimmed.prefix { !$0.isNewline })
      }
      // Respect the bridge's UTF-16 budget without splitting an emoji or accent.
      var remaining = 240
      return String(
        value.prefix { character in
          remaining -= character.utf16.count
          return remaining >= 0
        })
    }
  }
}

extension ClipboardArchive.Entry {
  /// Compute presentation-only details when the user selects the record.
  nonisolated var details: ClipsContentResult.Details? {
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
      else { return nil }
      domain = name
      let defaultPort = url.scheme?.lowercased() == "https" ? 443 : 80
      let label = url.port.flatMap { $0 == defaultPort ? nil : "\(name):\($0)" } ?? name
      host = label.utf16.count <= 1024 ? label : name
    case .color:
      let digits = text.trimmingCharacters(in: .whitespacesAndNewlines).dropFirst()
      let expanded = digits.count <= 4 ? digits.map { "\($0)\($0)" }.joined() : String(digits)
      guard let value = UInt32(expanded.prefix(6), radix: 16) else { return nil }
      rgb = "\(value >> 16), \((value >> 8) & 255), \(value & 255)"
    case .file, .image: return nil
    }
    return .init(
      characters: characters, words: words, lines: lines, host: host, domain: domain, rgb: rgb)
  }
}
