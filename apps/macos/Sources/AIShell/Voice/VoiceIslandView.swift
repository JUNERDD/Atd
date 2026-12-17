import AICore
import SwiftUI

extension IslandController {
  func measureVoice(card: Bool) -> IslandMeasure {
    let room = screenRoom()
    guard let voice = model.voice, card else {
      if model.voice?.shortcut != nil {
        return IslandMeasure(
          size: WindowSize(width: min(236.0, room.width), height: IslandMetrics.capsuleHeight))
      }
      let ideal =
        model.voice.map {
          Self.fittingSize(
            of: VoiceIslandView(model: model, voice: $0, card: false).fixedSize()
          ).width.rounded(.up)
        } ?? 320.0
      let width = min(max(320.0, ideal), IslandMetrics.maxShape.width, room.width)
      return IslandMeasure(size: WindowSize(width: width, height: IslandMetrics.capsuleHeight))
    }
    let view = VoiceIslandView(model: model, voice: voice, card: true)
    let chromeIdeal = Self.fittingSize(of: view.chromeWidthProbe.fixedSize()).width
    let sample = String((voice.state?.body ?? "").prefix(IslandAnswerCard.measuredLength))
    let markdown = voice.state?.isRequest != true
    let textIdeal =
      IslandAnswerText.measuredIdealWidth(text: sample, allowMarkdown: markdown)
      + IslandMetrics.cardPadding * 2
    let width = min(resultCardWidth(ideal: max(320, chromeIdeal, textIdeal)), room.width)
    let inner = max(1, width - IslandMetrics.cardPadding * 2)
    let answer = IslandAnswerText.measuredHeight(
      text: sample, width: inner, allowMarkdown: markdown)
    let footer = Self.height(of: view.footer, width: inner)
    let height = IslandMetrics.answerCardHeight(note: 0, answer: answer, footer: footer)
    return IslandMeasure(size: WindowSize(width: width, height: min(height, room.height)))
  }
}

struct VoiceIslandView: View {
  let model: IslandModel
  let voice: VoiceIsland
  let card: Bool
  @State private var hovered = false
  private var strings: ShellStrings { .shared }

  var body: some View {
    VStack(spacing: 0) {
      if card {
        IslandGrabber(model: model)
        VStack(spacing: 0) {
          header
          VoiceIslandReader(model: model, voice: voice, key: voice.keyID)
            .id(voice.keyID)
          footer
        }.padding([.horizontal, .bottom], IslandMetrics.cardPadding)
      } else if let message = voice.ended {
        notice(message).padding(4)
      } else if voice.shortcut != nil {
        VoiceDraftRow(voice: voice, model: model).padding(4)
      } else {
        call.padding(4)
      }
    }.accessibilityElement(children: .contain)
  }

  var chromeWidthProbe: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      footer
    }
    .padding(IslandMetrics.cardPadding)
  }

  var footer: some View {
    VStack(spacing: 0) {
      if case .approval(let displayed) = voice.state {
        VStack(spacing: 4) {
          VoiceDecisionButton(
            title: strings.voice(.deny), primary: false, disabled: voice.decisionPending
          ) {
            voice.decide(.deny, for: displayed)
          }
          VoiceDecisionButton(
            title: strings.voice(.allowOnce), primary: true, disabled: voice.decisionPending
          ) {
            voice.decide(.approve, for: displayed)
          }
        }
        .id([
          displayed.sessionId, displayed.turnId, displayed.taskId, displayed.runId,
          displayed.requestId, String(displayed.revision),
        ])
      }
      call.padding(.top, 4)
    }
  }

  private var header: some View {
    let title = voice.state?.title ?? strings.voice(.call)
    let total = voice.state?.total ?? 1
    let page = voice.state?.page ?? 0
    return HStack(spacing: 2) {
      Text(verbatim: title)
        .font(.system(size: 12, weight: .semibold)).foregroundStyle(.secondary)
        .lineLimit(1).truncationMode(.tail).help(title).accessibilityAddTraits(.isHeader)
        .padding(.leading, IslandMetrics.rowPadding)
      Spacer(minLength: 0)
      if !voice.approval, total > 1 {
        IslandIconButton(glyph: IslandIcons.scrollLeft, label: strings.voice(.previous)) {
          voice.session?.emit(.action(.previous))
        }.disabled(page == 0)
        Text(verbatim: "\(page+1)/\(total)").font(IslandType.hint).monospacedDigit()
        IslandIconButton(glyph: IslandIcons.scrollRight, label: strings.voice(.next)) {
          voice.session?.emit(.action(.next))
        }.disabled(page + 1 >= total)
      }
      if voice.draft {
        IslandTextButton(title: strings.voice(.editDraft), action: voice.open)
      } else if voice.state?.taskId != nil {
        IslandIconButton(glyph: "arrow-up-right", label: model.labels.openInAtd, action: voice.open)
      }
      if !voice.approval {
        IslandIconButton(
          glyph: voice.copied ? "check" : "copy",
          label: voice.copied ? model.labels.copied : model.labels.copy, action: voice.copy)
        IslandIconButton(
          glyph: IslandIcons.expand, label: strings.voice(.collapse), action: voice.toggle)
      }
    }.frame(height: IslandMetrics.headerHeight)
  }

  private func notice(_ message: String) -> some View {
    HStack(spacing: 2) {
      HStack(spacing: 6) {
        Image(nsImage: IslandCapsule.mark).renderingMode(.template).resizable().frame(
          width: IslandMetrics.glyphSide, height: IslandMetrics.glyphSide
        ).accessibilityHidden(true)
        Text(verbatim: message).font(IslandType.label).lineLimit(1).help(message)
        Text(verbatim: voice.endTime).font(IslandType.hint).monospacedDigit()
      }.padding(.leading, 8).modifier(IslandMoveHandle(model: model))
      Spacer(minLength: 0)
      if let task = voice.state?.taskId ?? voice.endAction?.taskId,
        voice.draft || task != voice.owner.shell?.shownComputerTaskId
          || voice.owner.shell?.panel.isVisible == false
      {
        IslandTextButton(
          title: strings.voice(voice.draft ? .editDraft : voice.approval ? .approval : .viewTask),
          action: voice.open)
      }
      IslandIconButton(
        glyph: AnnotationIcons.cancel, label: model.labels.dismiss, action: voice.dismiss)
    }
  }

  private var call: some View {
    let warning = voice.playbackFailed && !voice.approval && voice.phase == .ready
    return HStack(spacing: 2) {
      if !card { IslandGrip(model: model) }
      IslandIconButton(
        glyph: voice.muted ? "mic-off" : "mic", label: strings.voice(voice.muted ? .unmute : .mute)
      ) {
        voice.session?.control(voice.muted ? .unmute : .mute)
      }
      if voice.sharing {
        let label = strings.voice(.stopSharing) + (voice.shareArea.map { " · " + $0 } ?? "")
        IslandIconButton(glyph: "camera", label: label, foreground: .orange) {
          voice.session?.control(.stopSharing)
        }
      }
      Button(action: voice.toggle) {
        HStack(spacing: 6) {
          if warning {
            Text(verbatim: strings.voice(.playbackOff)).font(IslandType.label).lineLimit(1)
          } else if model.reduceMotion {
            Text(verbatim: strings.voice(voice.status)).font(IslandType.label).lineLimit(1)
          } else {
            VoiceDots(voice: voice, reduce: false)
          }
          TimelineView(.periodic(from: .now, by: 1)) { time in
            Text(verbatim: voice.duration(at: time.date)).font(IslandType.hint).monospacedDigit()
          }
        }.padding(.horizontal, 6).frame(height: 28)
      }.buttonStyle(IslandWashStyle(shape: Capsule(), hovered: hovered))
        .modifier(FloatingHover { hovered = $0 })
        .disabled(voice.approval || !voice.hasDetail)
        .accessibilityLabel(Text(verbatim: strings.voice(voice.expanded ? .collapse : .expand)))
        .accessibilityValue(Text(verbatim: strings.voice(warning ? .playbackFailed : voice.status)))
        .help(strings.voice(warning ? .playbackFailed : voice.expanded ? .collapse : .expand))
      if voice.manual, !voice.muted, !voice.approval, !voice.draft {
        if voice.phase == .listening {
          IslandIconButton(glyph: "check", label: strings.voice(.finish)) {
            voice.session?.finish()
          }
        } else if voice.phase == .speaking {
          IslandIconButton(glyph: "square-stop", label: strings.voice(.interrupt)) {
            voice.session?.interrupt()
          }
        }
      }
      if voice.phase == .paused, !voice.muted, !voice.approval, !voice.draft {
        IslandTextButton(title: strings.voice(voice.manual ? .manual : .resume)) {
          voice.session?.control(.resume)
        }
      }
      IslandIconButton(glyph: "phone-off", label: strings.voice(.hangUp), foreground: .white) {
        voice.session?.close()
      }
      .background(Color.red, in: Circle())
    }.frame(height: 28)
  }
}

private struct VoiceDecisionButton: View {
  let title: String
  let primary: Bool
  let disabled: Bool
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    Button(action: action) {
      Text(verbatim: title)
        .font(IslandType.label)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: 32)
    }
    .buttonStyle(VoiceDecisionStyle(shape: shape, primary: primary, hovered: hovered))
    .modifier(FloatingHover(enabled: !disabled) { hovered = $0 })
    .disabled(disabled)
  }
}

private struct VoiceDecisionStyle: ButtonStyle {
  let shape: RoundedRectangle
  let primary: Bool
  let hovered: Bool

  func makeBody(configuration: Configuration) -> some View {
    VoiceDecisionFace(
      configuration: configuration, shape: shape, primary: primary, hovered: hovered)
  }
}

private struct VoiceDecisionFace: View {
  let configuration: ButtonStyleConfiguration
  let shape: RoundedRectangle
  let primary: Bool
  let hovered: Bool
  @Environment(\.colorScheme) private var scheme
  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    let secondaryLevel = !isEnabled ? 0.09 : configuration.isPressed ? 0.19 : hovered ? 0.14 : 0.09
    let primaryOpacity = !isEnabled ? 0.45 : configuration.isPressed ? 0.75 : hovered ? 0.85 : 1.0
    configuration.label
      .foregroundStyle(
        primary
          ? (scheme == .dark ? Color.black : Color.white)
          : Color.primary.opacity(isEnabled ? 1 : 0.5)
      )
      .background {
        if primary {
          shape.fill(Color.primary.opacity(primaryOpacity))
        } else {
          IslandWash(level: secondaryLevel, shape: shape)
        }
      }
      .background { IslandFocusProbe() }
      .contentShape(shape)
  }
}
