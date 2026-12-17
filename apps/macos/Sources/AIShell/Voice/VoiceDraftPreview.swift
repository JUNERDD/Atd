import SwiftUI

/// The manual command field stays one line. Only its new suffix needs a clock.
struct VoiceDraftPreview: View {
  let text: String
  let reduce: Bool
  @State private var reveal = VoiceDraftReveal()

  var body: some View {
    TimelineView(.animation(minimumInterval: 1 / 30, paused: reduce || reveal.words.isEmpty)) {
      clock in
      let done = clock.date >= reveal.end
      Group {
        if done || reduce {
          Text(verbatim: text)
        } else {
          Text(reveal.line(at: clock.date))
        }
      }
      .onChange(of: done) { _, settled in
        if settled { reveal = VoiceDraftReveal() }
      }
    }
    .font(IslandType.hint).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
    .onChange(of: text, initial: true) { previous, current in
      reveal =
        reduce
        ? VoiceDraftReveal()
        : VoiceDraftReveal(
          previous: previous == current ? "" : previous, text: current, start: .now)
    }
  }
}

/// Match the transcript's word timing. Swift Character keeps composed glyphs together.
struct VoiceDraftReveal {
  private let prefix: String
  private let start: Date
  private(set) var words: [String] = []
  private static let duration = 0.15
  private static let stagger = 0.04

  init(previous: String = "", text: String = "", start: Date = .distantPast) {
    self.start = start
    prefix = previous.commonPrefix(with: text)
    let suffix = text.dropFirst(prefix.count)
    guard suffix.utf8.count <= 4096 else { return }
    var inWord = false
    for character in suffix {
      let latin = character.isASCII && (character.isLetter || character.isNumber)
      let attach = character.isPunctuation || character.isWhitespace || (latin && inWord)
      // The ninth group collects the remainder to cap the delay at 320 ms.
      if words.isEmpty || (!attach && words.count < 9) { words.append("") }
      words[words.count - 1].append(character)
      inWord = latin
    }
  }

  var end: Date {
    guard !words.isEmpty else { return .distantPast }
    return start.addingTimeInterval(Double(words.count - 1) * Self.stagger + Self.duration)
  }

  func line(at time: Date) -> AttributedString {
    var line = AttributedString(prefix)
    for (index, word) in words.enumerated() {
      let elapsed = time.timeIntervalSince(start) - Double(index) * Self.stagger
      let progress = min(1, max(0, elapsed / Self.duration))
      var part = AttributedString(word)
      part.foregroundColor = Color.secondary.opacity(1 - (1 - progress) * (1 - progress))
      line.append(part)
    }
    return line
  }
}
