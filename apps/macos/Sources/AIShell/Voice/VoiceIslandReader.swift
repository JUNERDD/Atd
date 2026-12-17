import AICore
import AppKit
import Carbon.HIToolbox
import SwiftUI

/// Both layers stay mounted during a transition. Only the visible reader owns
/// the keyboard and can save offsets for its result.
struct VoiceIslandReader: View {
  let model: IslandModel
  let voice: VoiceIsland
  let key: VoiceIsland.ReadingKey
  @Environment(\.floatingHoverActive) private var active
  @State private var owner = UUID()
  @State private var position = ScrollPosition(edge: .top)
  private struct Reading: Equatable {
    let viewport: Double
    let offset: Double
    let bottom: Double
  }
  @State private var viewport = 0.0
  @State private var bottom = 0.0

  var body: some View {
    IslandFadingScroll(reduceMotion: model.reduceMotion) {
      IslandAnswerText(text: voice.state?.body ?? "", allowMarkdown: voice.state?.isRequest != true)
        .padding(.vertical, 4)
    }
    .scrollPosition($position)
    .onScrollGeometryChange(for: Reading.self) {
      Reading(
        viewport: $0.containerSize.height, offset: $0.contentOffset.y,
        bottom: max(0, $0.contentSize.height - $0.containerSize.height))
    } action: { _, value in
      viewport = value.viewport
      bottom = value.bottom
      if active, voice.expanded, voice.reader?.owner == owner, voice.keyID == key,
        position.isPositionedByUser
      {
        voice.positions[key] = min(value.bottom, max(0, value.offset))
      }
    }
    .onChange(of: active, initial: true) { _, visible in
      guard visible, voice.keyID == key else { return voice.detachReader(owner) }
      voice.reader = (owner, key, move)
      restore()
    }
    // The entrance transform can shift AppKit's document origin by several points.
    // Align once at rest, without overriding a scroll the reader already made.
    .onChange(of: model.arrived) { _, settled in
      if settled, active, voice.reader?.owner == owner, !position.isPositionedByUser { restore() }
    }
    .onDisappear { voice.detachReader(owner) }
    .frame(maxHeight: .infinity)
  }

  private func restore() {
    let y = voice.positions[key] ?? 0
    if y <= AnswerOverflow.tolerance {
      position.scrollTo(edge: .top)
    } else if bottom > 0, y >= bottom - AnswerOverflow.tolerance {
      position.scrollTo(edge: .bottom)
    } else {
      position.scrollTo(y: y)
    }
  }

  private func move(_ code: Int) {
    switch code {
    case kVK_Home:
      position.scrollTo(edge: .top)
      voice.positions[key] = 0
    case kVK_End:
      position.scrollTo(edge: .bottom)
      voice.positions[key] = bottom
    default:
      let distance = max(1, viewport - 18) * (code == kVK_PageUp ? -1 : 1)
      let y = min(bottom, max(0, (voice.positions[key] ?? 0) + distance))
      voice.positions[key] = y
      position.scrollTo(y: y)
    }
  }
}

extension VoiceIsland {
  func closeCard() {
    guard cardHasKeyboard else { return }
    if approval { progress?.island.window.returnKeyboard() } else { toggle() }
  }

  func keyEquivalent(_ event: NSEvent) -> Bool {
    guard cardHasKeyboard, event.type == .keyDown, !approval,
      progress?.answerHasSelection == false
    else { return false }
    let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
    guard modifiers == .command, event.charactersIgnoringModifiers?.lowercased() == "c" else {
      return false
    }
    copy()
    return true
  }

  func key(_ event: NSEvent) -> Bool {
    guard cardHasKeyboard, event.type == .keyDown else { return false }
    if keyEquivalent(event) { return true }
    // A focused SwiftUI button accepts Space even without a key equivalent.
    // Keep the button's pointer and accessibility press actions intact.
    if approval, [kVK_Return, kVK_Space, kVK_ANSI_KeypadEnter].contains(Int(event.keyCode)) {
      return true
    }
    let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
    if modifiers.isEmpty,
      [kVK_PageUp, kVK_PageDown, kVK_Home, kVK_End].contains(Int(event.keyCode)),
      let reader, reader.key == keyID
    {
      reader.scroll(Int(event.keyCode))
      return true
    }
    if Int(event.keyCode) == kVK_Escape, modifiers.isEmpty {
      closeCard()
      return true
    }
    return false
  }

  func copy() {
    guard !approval, expanded, session?.collapsed == true, let body = state?.body, !body.isEmpty,
      progress?.arbiter.writeClipboard(body) == true
    else { return NSSound.beep() }
    copied = true
    let key = keyID
    Task { [weak self] in
      try? await Task.sleep(for: CommandProgressState.doneDuration)
      if self?.keyID == key { self?.copied = false }
    }
  }
}
