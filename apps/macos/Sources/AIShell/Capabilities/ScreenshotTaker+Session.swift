import AICore
import AppKit
import UniformTypeIdentifiers

/// What a capture session offers, how it runs, and its outcome in the calls' terms.
extension ScreenshotTaker {
  /// How a session went: refused before anything showed because Screen Recording is not
  /// granted, or ended with its outcome over what it presented.
  enum SessionRun {
    case handoffCancelled
    case notPermitted
    case ended(CaptureSession.Outcome, CapturePresentation)
  }

  /// What `request`'s session offers: an edit and a plain capture only annotate.
  func options(for request: ScreenshotRequest, reopening: ReopenBase?) -> CaptureSessionOptions {
    var options = CaptureSessionOptions()
    options.copyShortcut = copyShortcut()
    options.decisionRing = arbiter.decisionRing
    options.onLiveProbeCapture = onLiveProbeCapture
    let arbiter = arbiter
    options.copyText = { text in arbiter.writeClipboard(text, as: .screenshot) }
    options.reopening = reopening != nil
    if reopening != nil { return options }
    options.saveFolder = saveFolderURL().map { SaveFolderDisplay.name(for: $0) }
    options.canRecord = recorder != nil && request.toolbar
    options.mode = options.canRecord ? request.mode : .screenshot
    options.makeRecordAccessory = makeRecordAccessory
    guard request.toolbar else { return options }
    // A long screenshot goes to the island's result card; a caller waiting for an image gets none.
    options.offersLongScreenshot = true
    options.longScreenshotLog = longScreenshotLog
    options.longScreenshotConfirm = longScreenshotConfirm()
    options.commands = CaptureCommandRowSetup(
      commands: toolbarCommands, catalog: commandOptions(),
      onPick: { [weak self] id, values in self?.onCommandOptionsPicked?(id, values) },
      copyText: { text in arbiter.writeClipboard(text, as: .screenshot) },
      openSettings: { [weak self] in
        self?.opensCommandSettings = true
        self?.session?.cancel()
      })
    options.commands?.textCommands = textCommands
    options.commands?.textRuns = textRuns
    options.commands?.copyImage = { image, scale in
      arbiter.writeClipboard(as: .screenshot) {
        CaptureExport.copy(image, pixelScale: scale, to: $0)
      }
    }
    return options
  }

  /// One session, in the calls' terms (``end(_:presented:editing:)``).
  func runSession(
    reopening: ReopenBase?, request: ScreenshotRequest, writeTargets: WriteTargets?
  ) async throws(BridgeError) -> SessionEnd {
    // The bridge also answers "cancelled" after a copy, save or pin. Count the session's
    // actual outcome here, before converting it to the attachment-oriented bridge result.
    let observe = reopening == nil ? telemetry?.advanced() : nil
    var result = ShellTelemetryEvent.Capture.failed
    defer { observe?(.capture(result)) }
    switch try await run(reopening: reopening, request: request, writeTargets: writeTargets) {
    case .handoffCancelled:
      result = .cancelled
      throw BridgeError("The screenshot was cancelled.")
    case .notPermitted:
      result = .denied
      return .notPermitted
    case .ended(let outcome, let presented):
      result =
        switch outcome {
        case .cancelled, .wantsAccessibility: .cancelled
        case .failed: .failed
        case .record: .recording
        case .longScreenshot, .copiedLongScreenshot, .savedLongScreenshot: .longScreenshot
        case .confirmed, .launched, .copied, .saved, .pinned, .textResult: .screenshot
        }
      return try end(outcome, presented: presented, editing: reopening != nil)
    }
  }

  /// Detection runs only for a new capture; an edit opens with `reopening` preselected instead.
  func run(
    reopening: ReopenBase?, request: ScreenshotRequest, writeTargets: WriteTargets?
  ) async throws(BridgeError) -> SessionRun {
    // A build whose grant was revoked (or left with an earlier signature) captures only the
    // wallpaper and the menu bar, so the grant is checked on every capture before anything shows.
    guard CGPreflightScreenCaptureAccess() else {
      guard await ShortcutRelease.waitForHandoff() else {
        return .handoffCancelled
      }
      requestScreenAccess()
      return .notPermitted
    }
    let previousApp = NSWorkspace.shared.frontmostApplication.flatMap {
      $0 == NSRunningApplication.current ? nil : $0
    }
    let restorePanel = panel.prepareForCapture(hideAtd: hideAtd)
    let snapshot =
      reopening == nil
      ? WindowSnapshot.forScreenshot(hideAtd: hideAtd) : WindowSnapshot(entries: [])
    let targetRead: Task<ShortcutCommandEvent.Target?, Never>?
    let session: CaptureSession
    defer { self.session = nil }
    var presented: CapturePresentation
    do {
      async let freezer = DisplayFreezer.prepare(keeping: snapshot.keptAtdWindows)
      // Read while the app in front still has its field focused; the freeze runs meanwhile.
      targetRead =
        request.toolbar
        ? writeTargets.map { targets in
          Task { await targets.capture(after: .unread) }
        } : nil
      session = CaptureSession(
        targeting: targeting, offersTrustRequest: !trustRequested,
        regions: reopening == nil ? regions : CaptureRegionMemory(),
        options: options(for: request, reopening: reopening), makeEditor: makeEditor)
      self.session = session
      session.reader.telemetry = telemetry
      session.observeFirstFreeze = telemetry?.captureTiming(.freeze)
      session.longScreenshot.snapshot = snapshot
      if reopening == nil { session.begin(windows: snapshot.windows) }
      presented = try await session.present(
        reopening: reopening, snapshot: snapshot, freezer: try await freezer,
        targetRead: targetRead, needsHandoff: true)
    } catch {
      targetRead?.cancel()
      session.cancel()
      _ = await session.run()
      restorePanel()
      if DisplayFreezer.isPermissionError(error) {
        guard await ShortcutRelease.waitForHandoff() else {
          return .handoffCancelled
        }
        requestScreenAccess()
        return .notPermitted
      }
      throw (error as? BridgeError) ?? BridgeError("The screen could not be captured.")
    }
    let outcome = await session.run()
    switch outcome {
    case .confirmed, .launched, .textResult(.insert):
      presented.target = await targetRead?.value
    case .cancelled, .wantsAccessibility, .failed, .copied, .saved, .pinned, .record,
      .longScreenshot, .copiedLongScreenshot, .savedLongScreenshot, .textResult(.open):
      targetRead?.cancel()
    }
    // The previous app gets activation back before the panel reappears, so a panel that had the
    // keyboard is key over it exactly as before (non-activating, like a summon), and one that
    // did not returns behind the windows that covered it.
    if NSApp.isActive, let previousApp { _ = previousApp.activate(from: .current, options: []) }
    restorePanel()
    // Auto-scroll was refused for its permission during the long screenshot.
    if session.longScreenshot.asksForTrust { requestTrust() }
    return .ended(outcome, presented)
  }

  /// The session's outcome as the calls see it: a record request gets the window and the app it
  /// shows from the snapshot, and its region is remembered like a confirmed one.
  private func end(
    _ outcome: CaptureSession.Outcome, presented: CapturePresentation, editing: Bool
  )
    throws(BridgeError) -> SessionEnd
  {
    func confirmed(_ capture: CaptureConfirmation, _ launch: CaptureLaunch?) -> SessionEnd {
      .confirmed(
        Confirmed(
          capture: capture, launch: launch, target: presented.target,
          capturedAt: presented.capturedAt, snapshot: presented.snapshot))
    }
    switch outcome {
    case .cancelled:
      return .cancelled
    case .wantsAccessibility:
      requestTrust()
      return .cancelled
    case .failed:
      throw BridgeError("The screenshot could not be prepared.")
    case .confirmed(let capture):
      return confirmed(capture, nil)
    case .launched(let capture, let launch):
      return confirmed(capture, launch)
    case .copied(let capture):
      if !editing {
        regions.remember(
          capture.selection, displayID: capture.displayID, displayFrame: capture.displayFrame)
      }
      if arbiter.writeClipboard(as: .screenshot, { CaptureExport.copy(capture, to: $0) }) {
        showCopied?()
      }
      return .cancelled
    case .saved(let capture, let destination):
      if !editing {
        regions.remember(
          capture.selection, displayID: capture.displayID, displayFrame: capture.displayFrame)
      }
      return .saved(capture, destination: destination)
    case .pinned(let capture):
      if !editing {
        regions.remember(
          capture.selection, displayID: capture.displayID, displayFrame: capture.displayFrame)
      }
      return .pinned(capture)
    case .record(let request):
      regions.remember(
        request.rect, displayID: request.displayID, displayFrame: request.displayFrame)
      let quartz = request.rect.offsetBy(
        dx: request.displayFrame.minX, dy: request.displayFrame.minY)
      let subject = presented.snapshot.subject(of: quartz)
      return .record(
        CaptureRecordRequest(
          displayID: request.displayID, displayFrame: request.displayFrame, rect: request.rect,
          windowID: subject.windowID, appName: subject.app, bundleID: subject.bundleID))
    case .longScreenshot(let shot):
      return .longScreenshot(shot)
    case .copiedLongScreenshot(let shot):
      return .copiedLongScreenshot(shot)
    case .savedLongScreenshot(let shot):
      return .savedLongScreenshot(shot)
    case .textResult(let handoff):
      return .textResult(handoff)
    }
  }

  /// Writes a screenshot or live long screenshot at full pixel resolution to `destination`, the
  /// configured save folder, or a chosen file URL when "Ask each time" is selected.
  func save(_ image: CGImage, scale: CGFloat, long: Bool, destination: URL?) {
    let capturedAt = Date()
    let folder = destination == nil ? saveFolderURL() : nil
    let chooseSaveFile = chooseSaveFile
    let showSaved = showSaved
    let showSaveFailed = showSaveFailed
    Task {
      let targetURL: URL?
      if let destination {
        targetURL = destination
      } else if let folder {
        do {
          let savedURL = try await CaptureExport.saveScreenshot(
            image, scale: scale, capturedAt: capturedAt, long: long, in: folder)
          showSaved?(SaveFolderDisplay.parentName(of: savedURL))
        } catch {
          showSaveFailed?(ShellStrings.shared.text(ScreenshotSaveStringKey.saveFailed))
        }
        return
      } else {
        let suggestedName =
          long
          ? LongScreenshotExportRules.fileName(capturedAt: capturedAt, encoding: .png)
          : ScreenshotRules.fileName(capturedAt: capturedAt, encoding: .png)
        targetURL = await chooseSaveFile?(suggestedName, .png)
      }
      guard let targetURL else { return }
      do {
        let savedURL = try await CaptureExport.saveScreenshotToFile(
          image, scale: scale, destination: targetURL)
        showSaved?(SaveFolderDisplay.parentName(of: savedURL))
      } catch {
        showSaveFailed?(ShellStrings.shared.text(ScreenshotSaveStringKey.saveFailed))
      }
    }
  }

  /// Puts a long screenshot copied from its live phase on the clipboard: the whole stitched
  /// image, as the result card's Copy puts an untouched one (PNG, with TIFF while it is not too
  /// large), encoded off the main actor and written under the screenshot's clipboard claim. A
  /// beep says it could not be.
  func copy(_ shot: LongScreenshotImage) {
    Task { [weak self, arbiter] in
      guard
        let clipboard = await CaptureExport.longScreenshotClipboard(shot.image, scale: shot.scale),
        arbiter.writeClipboard(as: .screenshot, { CaptureExport.copy(clipboard, to: $0) })
      else { return NSSound.beep() }
      self?.showCopied?()
    }
  }

  /// Asks for Accessibility once the overlays are gone (their session offered the request only
  /// while none was made this launch, ``trustRequested``).
  private func requestTrust() {
    trustRequested = true
    SelectionReader.requestTrust()
  }

  /// Opens a lightweight floating pin window holding only the cropped capture after the session
  /// tears down its full-screen overlays.
  func presentPinnedWindow(_ capture: CaptureConfirmation) {
    let logicalSize = capture.selection.size
    let quartz = capture.selection.offsetBy(
      dx: capture.displayFrame.minX, dy: capture.displayFrame.minY)
    let primaryHeight =
      NSScreen.screens.first(where: { $0.frame.origin == .zero })?.frame.height
      ?? NSScreen.screens.first?.frame.height ?? NSScreen.main?.frame.height ?? 0
    var origin: CGPoint? =
      primaryHeight > 0
      ? CaptureCoordinates.flip(quartz, primaryHeight: primaryHeight).origin
      : nil
    if let current = origin,
      pinnedWindows.contains(where: {
        abs($0.frame.minX - current.x) < 4 && abs($0.frame.minY - current.y) < 4
      })
    {
      origin = CGPoint(x: current.x + 16, y: current.y - 16)
    }
    let cgImage = capture.image
    let pixelScale = capture.pixelScale
    let window = CapturePinnedWindow(
      image: NSImage(cgImage: cgImage, size: logicalSize), logicalSize: logicalSize, origin: origin,
      onCopy: { [weak self] in
        guard let self else { return false }
        return arbiter.writeClipboard(as: .screenshot) {
          CaptureExport.copy(cgImage, pixelScale: pixelScale, to: $0)
        }
      },
      onClose: { [weak self] closed in
        self?.pinnedWindows.removeAll { $0 === closed }
      })
    pinnedWindows.append(window)
    window.orderFrontRegardless()
  }
}
