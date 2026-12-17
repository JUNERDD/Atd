import AICore
import AppKit

/// What a capture session keeps for the long screenshot (``CaptureSession+LongScreenshot.swift``):
/// the windows on screen when it started, the scroll areas Accessibility found under its
/// selections, and the live phase while it runs. ``end()`` drops all of it with the session, so
/// no stitched pixels, preview or monitor outlives it.
final class CaptureLongScreenshot {
  /// The live phase: the engine stitching the selection, its chrome beside the selection, and the
  /// monitors that keep the keyboard and see the user's scrolling while input passes through.
  final class Live {
    /// The selection in desktop points, within one display.
    let selection: CGRect
    let capture: LongScreenshotCapture
    let chrome: any LongScreenshotChromeHosting
    let backdrops: [LongScreenshotBackdrop]
    let passThrough = LongScreenshotPassThrough()
    /// The size label and bottom shortcuts don't change as the viewport moves.
    var displayed: LongScreenshotProgress
    var language = ShellStrings.shared.language
    /// Done was asked for: the engine is putting the image together, and input waits for it.
    var finishing = false
    /// The engine handed its image over; there is nothing left to cancel.
    var finished = false

    init(
      selection: CGRect, capture: LongScreenshotCapture, chrome: any LongScreenshotChromeHosting,
      backdrops: [LongScreenshotBackdrop]
    ) {
      self.selection = selection
      self.capture = capture
      displayed = capture.progress
      self.chrome = chrome
      self.backdrops = backdrops
    }

    func updateBackdrops(area: CGRect?, label: String?, primaryID: CGDirectDisplayID) {
      for backdrop in backdrops {
        backdrop.update(area: area, label: backdrop.displayID == primaryID ? label : nil)
      }
    }

    /// Removes the monitors, the chrome, and the backdrop panels, and stops the engine unless it
    /// finished.
    fileprivate func stop() {
      passThrough.stop()
      chrome.remove()
      for backdrop in backdrops { backdrop.close() }
      capture.onChange = nil
      capture.onStop = nil
      if !finished { capture.cancel() }
    }
  }

  /// What Accessibility found under one selection (desktop points).
  struct Answer {
    let selection: CGRect
    let probe: LongScreenshotScrollProbe
  }

  /// How many answers are kept, the latest last; going back to a recent selection, as Esc from
  /// the live phase does, never asks again.
  private static let kept = 8

  /// The windows on screen when the session started, before any overlay: they name the app the
  /// selection lies over.
  var snapshot = WindowSnapshot(entries: [])
  var freezer: DisplayFreezer?
  /// The probe in flight, for the selection of the moment.
  var probe: Task<Void, Never>?
  private var answers: [Answer] = []
  private(set) var live: Live?
  /// Auto-scroll was refused for its permission: the status row says so until it next starts.
  var needsPermission = false
  /// The last settled availability for a single-display selection; held across `.checking` while a
  /// moved or resized selection is looked at again so neither the toolbar button nor the bottom
  /// bar flickers on nudges or drags.
  var lastSettled: LongScreenshotAvailability?
  /// ⌘↓ or the toolbar button was pressed while a re-probe was in flight; starts once it settles.
  var startWhenReady = false
  /// Accessibility is to be asked for once the overlays are gone, as the Accessibility hint's
  /// request is: the system's prompt would open beneath them.
  var asksForTrust = false

  /// The answer for `selection`, nil while none is known.
  func answer(for selection: CGRect) -> Answer? {
    answers.last { $0.selection == selection }
  }

  func remember(_ probe: LongScreenshotScrollProbe, under selection: CGRect) {
    answers.removeAll { $0.selection == selection }
    answers.append(Answer(selection: selection, probe: probe))
    if answers.count > Self.kept { answers.removeFirst() }
  }

  func begin(_ live: Live) {
    endLive()
    self.live = live
  }

  /// Ends the live phase, if one runs. Its callbacks stop reaching the session first, so nothing
  /// the engine reports while it stops is taken for the phase.
  func endLive() {
    guard let live else { return }
    self.live = nil
    live.stop()
  }

  /// Clears per-selection probe state when returning to idle or ending the session.
  func resetSelection() {
    probe?.cancel()
    probe = nil
    lastSettled = nil
    startWhenReady = false
  }

  /// The session ended.
  func end() {
    resetSelection()
    endLive()
    freezer = nil
    answers = []
  }
}
