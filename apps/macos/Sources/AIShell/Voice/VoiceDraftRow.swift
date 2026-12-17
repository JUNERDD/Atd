import AICore
import SwiftUI

struct VoiceDraftRow: View {
  let voice: VoiceIsland
  let model: IslandModel
  @State private var hovered = false
  @State private var overOrb = false
  private var strings: ShellStrings { .shared }

  var body: some View {
    HStack(spacing: voice.manualDraft ? 2 : 4) {
      if voice.manualDraft {
        IslandIconButton(glyph: AnnotationIcons.cancel, label: strings.voice(.cancel)) {
          voice.session?.close()
        }
        wave
        IslandIconButton(glyph: "check", label: strings.voice(.finish)) { voice.session?.finish() }
      } else {
        wave.modifier(IslandMoveHandle(model: model, actsOnClick: true))
          .accessibilityHint(Text(verbatim: model.labels.move))
        Button {
          voice.session?.finish()
        } label: {
          VoiceShortcutOrb(
            level: { [weak voice] in voice?.currentLevel ?? 0 },
            preparing: voice.phase != .listening,
            reduce: model.reduceMotion)
        }
        .buttonStyle(IslandWashStyle(shape: Circle(), hovered: overOrb))
        .modifier(FloatingHover { overOrb = $0 })
        .accessibilityLabel(Text(verbatim: strings.voice(.finish)))
        .accessibilityValue(Text(verbatim: strings.voice(voice.status)))
        .help(strings.voice(.finish))
        .disabled(voice.phase != .listening && voice.phase != .paused)
      }
    }.frame(height: 28)
  }

  private var wave: some View {
    Button {
      if voice.manualDraft {
        voice.session?.control(voice.phase == .paused ? .resume : .pause)
      } else {
        voice.session?.close()
      }
    } label: {
      Group {
        if voice.phase == .paused {
          Text(verbatim: strings.voice(.resume)).font(IslandType.label)
        } else if model.reduceMotion {
          Text(verbatim: strings.voice(voice.status)).font(IslandType.label)
        } else {
          VoiceDots(voice: voice, reduce: model.reduceMotion).transition(
            .scale(scale: 0.3).combined(with: .opacity))
        }
      }.frame(maxWidth: .infinity, minHeight: 28)
    }
    .buttonStyle(IslandWashStyle(shape: Capsule(), hovered: hovered))
    .modifier(FloatingHover { hovered = $0 })
    .accessibilityLabel(
      Text(
        verbatim: strings.voice(
          voice.manualDraft ? (voice.phase == .paused ? .resume : .pause) : .cancel))
    )
    .help(
      strings.voice(voice.manualDraft ? (voice.phase == .paused ? .resume : .pause) : .cancel)
    )
    .animation(.easeInOut(duration: 0.16), value: voice.phase)
  }
}
