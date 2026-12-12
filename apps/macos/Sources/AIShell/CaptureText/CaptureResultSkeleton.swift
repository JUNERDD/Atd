import AICore
import AppKit
import SwiftUI

/// Shared spacing and padding between ``CaptureResultBody``'s loaded rows and
/// ``CaptureResultSkeleton`` so placeholders match their target geometry without drift.
enum CaptureResultLayout {
  static let listInset: CGFloat = 2
  static let listSpacing: CGFloat = 2
  static let rowHorizontalPadding: CGFloat = 6
  static let rowVerticalPadding: CGFloat = 4
  static let itemSpacing: CGFloat = 8
  static let badgeSide: CGFloat = 18
  static let replacementLineSpacing: CGFloat = 2
}

/// Placeholder bars on the faint wash shaped like the target ``CaptureResultCard/Body`` until the
/// first content arrives; the note's spinner says the run is working.
struct CaptureResultSkeleton: View {
  let kind: CaptureResultCard.Body.Skeleton

  /// The card's body width inside its horizontal padding (`340 pt`).
  private static let bodyWidth = CaptureResultPlacement.cardWidth - IslandMetrics.cardPadding * 2
  /// Answer text width inside ``IslandMetrics/rowPadding``, also matching a replacement row's inner
  /// width (`listInset + rowHorizontalPadding == 8 pt` on each side).
  private static let contentWidth = bodyWidth - IslandMetrics.rowPadding * 2
  /// An item row's text width after the 18 pt badge and 8 pt spacing.
  private static let itemTextWidth =
    contentWidth - CaptureResultLayout.badgeSide - CaptureResultLayout.itemSpacing

  /// Single-line heights of ``IslandType/answer`` (13 pt) and ``IslandType/hint`` (12 pt) from
  /// AppKit's layout metrics.
  private static let answerLineHeight = NSLayoutManager().defaultLineHeight(
    for: ResultTextStyle.font(size: ResultTextStyle.size))
  private static let hintLineHeight = NSLayoutManager().defaultLineHeight(
    for: ResultTextStyle.font(size: 12))

  /// Visual capsule heights matching each font's cap height, centred inside its line box so line
  /// rhythm and total height match loaded text.
  private static let answerBarHeight: CGFloat = 10
  private static let hintBarHeight: CGFloat = 8

  private static let primaryWash = 0.08
  private static let secondaryWash = 0.05

  var body: some View {
    Group {
      switch kind {
      case .answer:
        answer
      case .items:
        items
      case .replacements:
        replacements
      }
    }
    .accessibilityHidden(true)
  }

  /// Two lines in ``IslandAnswerText``'s line box and horizontal padding (no extra vertical padding
  /// beyond the panel's ``IslandMetrics/sectionGap``).
  private var answer: some View {
    VStack(alignment: .leading, spacing: 0) {
      bar(width: nil, height: Self.answerBarHeight, lineHeight: Self.answerLineHeight)
      bar(
        width: Self.contentWidth * 0.62, height: Self.answerBarHeight,
        lineHeight: Self.answerLineHeight)
    }
    .padding(.horizontal, IslandMetrics.rowPadding)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// Two ``CaptureResultItem`` rows: 18 pt circular badge placeholder beside an answer-height text
  /// bar inside the ``CaptureResultRow`` and list insets.
  private var items: some View {
    VStack(alignment: .leading, spacing: CaptureResultLayout.listSpacing) {
      itemRow(width: nil)
      itemRow(width: Self.itemTextWidth * 0.68)
    }
    .padding(.horizontal, CaptureResultLayout.listInset)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func itemRow(width: CGFloat?) -> some View {
    HStack(alignment: .center, spacing: CaptureResultLayout.itemSpacing) {
      IslandWash(level: Self.primaryWash, shape: Circle())
        .frame(width: CaptureResultLayout.badgeSide, height: CaptureResultLayout.badgeSide)
      bar(width: width, height: Self.answerBarHeight, lineHeight: Self.answerLineHeight)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, CaptureResultLayout.rowHorizontalPadding)
    .padding(.vertical, CaptureResultLayout.rowVerticalPadding)
  }

  /// Two ``CaptureResultReplacementRow`` rows: answer-height primary bar over a hint-height
  /// secondary bar inside the ``CaptureResultRow`` and list insets.
  private var replacements: some View {
    VStack(alignment: .leading, spacing: CaptureResultLayout.listSpacing) {
      replacementRow(primary: nil, secondary: Self.contentWidth * 0.72)
      replacementRow(primary: Self.contentWidth * 0.78, secondary: Self.contentWidth * 0.56)
    }
    .padding(.horizontal, CaptureResultLayout.listInset)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func replacementRow(primary: CGFloat?, secondary: CGFloat) -> some View {
    VStack(alignment: .leading, spacing: CaptureResultLayout.replacementLineSpacing) {
      bar(width: primary, height: Self.answerBarHeight, lineHeight: Self.answerLineHeight)
      bar(
        width: secondary, height: Self.hintBarHeight, lineHeight: Self.hintLineHeight,
        level: Self.secondaryWash)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, CaptureResultLayout.rowHorizontalPadding)
    .padding(.vertical, CaptureResultLayout.rowVerticalPadding)
  }

  /// One capsule bar centred in its font's line box height; `width` nil spans the track.
  private func bar(
    width: CGFloat?, height: CGFloat, lineHeight: CGFloat, level: Double = primaryWash
  ) -> some View {
    IslandWash(level: level, shape: Capsule())
      .frame(width: width, height: height)
      .frame(maxWidth: width == nil ? .infinity : nil, alignment: .leading)
      .frame(height: lineHeight, alignment: .center)
  }
}
