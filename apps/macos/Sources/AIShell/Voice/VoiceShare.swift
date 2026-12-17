import AICore
import AppKit
@_weakLinked import ScreenCaptureKit

/// The system capture overlay establishes the region and masking document. A new turn may
/// retain one crop, never an entire display or the screen text/metadata attachment.
final class VoiceShare {
  private struct Pending {
    let id = UUID().uuidString
    let image: CGImage
    let date: Date
  }
  private var pending: Pending?
  private var confirming = false
  private weak var shell: ShellController?
  private var selection: CGRect?
  private var displayID: CGDirectDisplayID?
  private var windows = [CaptureWindow]()
  private var document = AnnotationDocument()
  private var cancelled = false
  private(set) var selecting = false
  init(shell: ShellController) { self.shell = shell }

  var area: String? {
    selection.map { ScreenshotRules.sizeLabel(points: $0.size, pixelWidth: nil, pixelHeight: nil) }
  }

  /// Only the system overlay is allowed to withdraw the panel. Screen capture,
  /// export and import still require the call controls to remain visible.
  private func pick(_ capture: ScreenshotTaker, reopening: ReopenBase?) async throws
    -> ScreenshotTaker.SessionEnd
  {
    guard !cancelled, !Task.isCancelled else { throw CancellationError() }
    selecting = true
    defer { selecting = false }
    return try await capture.runSession(reopening: reopening, request: .image, writeTargets: nil)
  }

  func choose() async throws {
    guard let shell, !cancelled, !Task.isCancelled else { throw CancellationError() }
    let capture = shell.screenshots
    let claim = try capture.claim()
    defer { capture.release(claim) }
    guard
      case .confirmed(let selected) = try await pick(capture, reopening: nil),
      !cancelled, !Task.isCancelled
    else { throw CancellationError() }
    let shot = selected.capture
    let rect = shot.selection.offsetBy(dx: shot.displayFrame.minX, dy: shot.displayFrame.minY)
    guard shot.displayFrame.contains(rect) else { throw CancellationError() }
    selection = rect
    displayID = shot.displayID
    document = shot.document
    windows = selected.snapshot.windows.filter { $0.quartzFrame.intersects(rect) }
  }

  /// Only compare window identity, geometry and stacking. No additional pixels are
  /// read while the user is deciding whether to send the reviewed crop.
  var valid: Bool {
    guard !cancelled, let selection, let displayID, CGPreflightScreenCaptureAccess(),
      CGDisplayIsActive(displayID) != 0, CGDisplayBounds(displayID).contains(selection)
    else { return false }
    return windows == WindowSnapshot.take().windows.filter { $0.quartzFrame.intersects(selection) }
  }

  func frame() async throws -> VoiceFrame {
    guard let shell, let selection, let displayID, !Task.isCancelled, valid
    else { throw CancellationError() }
    let capture = shell.screenshots
    let claim = try capture.claim()
    defer { capture.release(claim) }
    let content = try await SCShareableContent.excludingDesktopWindows(
      false, onScreenWindowsOnly: true)
    guard let display = content.displays.first(where: { $0.displayID == displayID }),
      display.frame.contains(selection), !Task.isCancelled, valid
    else { throw CancellationError() }
    let filter = SCContentFilter(
      display: display,
      excludingApplications: content.applications.filter {
        $0.processID == ProcessInfo.processInfo.processIdentifier
      }, exceptingWindows: [])
    let config = SCStreamConfiguration()
    let scale = CGFloat(filter.pointPixelScale)
    config.sourceRect = selection.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
    config.width = Int((selection.width * scale).rounded())
    config.height = Int((selection.height * scale).rounded())
    config.showsCursor = false
    let now = Date()
    let cursor = CGEvent(source: nil)?.location
    guard let cursor, selection.contains(cursor) else { throw CancellationError() }
    let image = try await SCScreenshotManager.captureImage(
      contentFilter: filter, configuration: config)
    guard !Task.isCancelled, valid else { throw CancellationError() }
    let base = ReopenBase(image: image, scale: scale, document: document)
    guard
      case .confirmed(let edited) = try await pick(capture, reopening: base),
      !Task.isCancelled, valid
    else { throw CancellationError() }
    // The annotation editor composites the crop over a frozen display. Never export a
    // moved/resized selection, even when it has the same number of pixels as the crop.
    let shot = edited.capture
    guard
      let placement = ReopenPlacement.place(
        width: image.width, height: image.height, imageScale: scale, screen: shot.displayFrame.size,
        displayScale: shot.pixelScale, keepsSize: !document.isEmpty),
      Int((shot.selection.minX * shot.pixelScale).rounded()) == Int(placement.imagePixels.minX),
      Int((shot.selection.minY * shot.pixelScale).rounded()) == Int(placement.imagePixels.minY),
      shot.image.width == Int(placement.imagePixels.width),
      shot.image.height == Int(placement.imagePixels.height)
    else { throw CancellationError() }
    // Edits to masks must still cover the same region on subsequent turns.
    document = shot.document
    let candidate = Pending(image: shot.image, date: now)
    guard let jpeg = await Self.thumbnail(candidate.image), !Task.isCancelled, valid else {
      throw CancellationError()
    }
    pending = candidate
    return .init(
      id: candidate.id, jpegBase64: jpeg, x: (cursor.x - selection.minX) / selection.width,
      y: (cursor.y - selection.minY) / selection.height, capturedAt: CapturedText.timestamp(now))
  }

  @concurrent
  nonisolated private static func thumbnail(_ image: CGImage) async -> String? {
    let size = CGSize(width: image.width, height: image.height)
    return NativeCaptureImage.previewFrame(image, size: size, crop: nil, longEdge: 1024)?
      .data.base64EncodedString()
  }

  func discard(_ id: String? = nil) {
    if id == nil || pending?.id == id { pending = nil }
  }

  /// A preview never enters the shared resource store or the recent-file list.
  /// Consume it once before suspending and recheck the original scope at each handoff.
  func confirm(_ id: String, active: () -> Bool) async throws -> FileRef {
    guard let shell, !confirming, let candidate = pending, candidate.id == id, active() else {
      throw CancellationError()
    }
    confirming = true
    defer {
      confirming = false
      discard(id)
    }
    func authorized() -> Bool {
      pending?.id == id && active() && valid && !Task.isCancelled
    }
    guard authorized() else { throw CancellationError() }
    let folder = URL.temporaryDirectory.appending(path: "voice-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let url = try await CaptureExport.store(candidate.image, capturedAt: candidate.date, in: folder)
    guard authorized(),
      let resource = try await shell.attachments.importPaths([url]).imported.first?.resource,
      authorized()
    else { throw CancellationError() }
    return FileRef(resource)
  }

  func stop() {
    cancelled = true
    discard()
    if selecting { shell?.screenshots.cancel() }
  }
}

extension VoiceSession {
  func validateSharing() {
    guard !shareInProgress, let shared, !shared.valid else { return }
    shared.stop()
    self.shared = nil
    review = true
    emit(.phase(text: ShellStrings.shared.voice(.shareReview)))
  }

  func confirmFrame(_ params: VoiceConfirmFrameParams) async throws -> FileRef {
    guard let shared else { throw CancellationError() }
    return try await shared.confirm(params.frameId) {
      self.current && self.visible && self.isCall && !self.collapsed && self.shared === shared
        && !self.inputHeld && !self.shareInProgress && self.phase == .waiting && self.review
        && params.sessionId == self.id && params.turnId == self.turn
        && params.operationId == self.operation
    }
  }

  func share() {
    guard !inputHeld, !shareInProgress, visible, let shell = owner.shell else { return }
    if phase == .waiting, review {
      shared?.stop()
      let replacement = VoiceShare(shell: shell)
      shared = replacement
      emit(.frame())
      captureFrame(replacement, text: nil, original: nil)
      return
    }
    guard shared == nil, [.ready, .listening].contains(phase) || manual && phase == .paused
    else { return }
    pause()
    let scope = VoiceShare(shell: shell)
    shared = scope
    shareInProgress = true
    shareTask?.cancel()
    shareTask = Task { [weak self, turn] in
      guard let self, owns(scope, turn: turn, phase: .paused) else { return }
      defer { finishSharingStep() }
      let chosen = (try? await scope.choose()) != nil
      guard owns(scope, turn: turn, phase: .paused) else { return }
      if !chosen || !scope.valid { shared = nil }
      emit(.phase())
    }
  }

  private func owns(_ scope: VoiceShare, turn: String, phase: VoicePhase) -> Bool {
    guard current, !Task.isCancelled, shared === scope, self.turn == turn, self.phase == phase
    else { return false }
    guard visible else {
      close()
      return false
    }
    return true
  }

  private func finishSharingStep() {
    shareInProgress = false
    guard advanceAfterShare else { return }
    advanceAfterShare = false
    if current, visible, !inputHeld { next() }
  }

  /// A replacement is attached to an existing review. Only an initial frame
  /// completes a pending final, even if the user cancels the picker.
  func captureFrame(_ scope: VoiceShare, text: String?, original: String?) {
    shareInProgress = true
    let expected: VoicePhase = text == nil ? .waiting : .finalizing
    shareTask?.cancel()
    shareTask = Task { [weak self, turn] in
      guard let self, owns(scope, turn: turn, phase: expected) else { return }
      defer { finishSharingStep() }
      do {
        if text == nil {
          try await scope.choose()
          guard owns(scope, turn: turn, phase: expected) else { return }
        }
        let frame = try await scope.frame()
        guard owns(scope, turn: turn, phase: expected) else { return }
        emit(.frame(frame))
      } catch {
        guard owns(scope, turn: turn, phase: expected) else { return }
        shared = nil
        review = true
        if text == nil { emit(.phase(text: ShellStrings.shared.voice(.shareReview))) }
      }
      guard let text else { return }
      review = true
      phase = .waiting
      emit(.final(text: text, original: original))
      if shared == nil { emit(.phase(text: ShellStrings.shared.voice(.shareReview))) }
    }
  }
}
