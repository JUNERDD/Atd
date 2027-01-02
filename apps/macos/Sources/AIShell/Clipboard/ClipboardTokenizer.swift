import Foundation
import GRDB

/// One posting per scalar makes even a single Chinese character searchable.
/// Within short words, "board" produces board, oard, ard and rd: a prefix
/// lookup on those suffixes can prove an infix match without reading the text.
/// Cap longer runs (including unbroken CJK prose) at three-scalar windows so
/// index growth stays linear even for very long identifiers and documents.
nonisolated final class ClipboardTokenizer: FTS5CustomTokenizer {
  static let name = "clipgram"
  static let wordLimit = 12

  init(db: Database, arguments: [String]) {}

  func tokenize(
    context: UnsafeMutableRawPointer?, tokenization: FTS5Tokenization,
    pText: UnsafePointer<CChar>?, nText: CInt, tokenCallback: @escaping FTS5TokenCallback
  ) -> CInt {
    guard let start = pText, nText > 0 else { return 0 }
    // Queries already consist of individually quoted, folded tokens.
    if tokenization.contains(.query) { return tokenCallback(context, 0, start, nText, 0, nText) }
    let input = String(
      decoding: UnsafeRawBufferPointer(start: start, count: Int(nText)), as: UTF8.self)
    var offset = 0
    var previous: Int?
    var letters: [Int] = []

    func emit(_ from: Int, _ to: Int) -> CInt {
      tokenCallback(context, 0, start + from, CInt(to - from), CInt(from), CInt(to))
    }

    func endWord() -> CInt {
      defer { letters.removeAll(keepingCapacity: true) }
      for (index, first) in letters.dropLast().enumerated() {
        let shorten = letters.count > Self.wordLimit && index + 3 < letters.count
        let result = emit(first, shorten ? letters[index + 3] : offset)
        if result != 0 { return result }
      }
      return 0
    }

    for scalar in input.unicodeScalars {
      if scalar.properties.isAlphabetic {
        letters.append(offset)
      } else if !letters.isEmpty {
        let result = endWord()
        if result != 0 { return result }
      }
      let first = offset
      offset += scalar.utf8.count
      guard offset <= nText else { return 1 }
      if scalar.properties.isWhitespace {
        previous = nil
        continue
      }
      // Pairs across punctuation, digits and emoji are literal tokens.
      // Pairs within words are already prefixes of the suffixes above.
      if let previous, letters.count < 2 {
        let result = emit(previous, offset)
        if result != 0 { return result }
      }
      let result = emit(first, offset)
      if result != 0 { return result }
      previous = first
    }
    return endWord()
  }
}
