import AICore
import AppKit
@_weakLinked import ScreenCaptureKit

extension LongScreenshotCapture {
  struct Target {
    let displayID: CGDirectDisplayID
    /// The display's Quartz frame.
    let displayFrame: CGRect
    /// Display-local view points, origin top-left.
    let selection: CGRect
    /// The scroll area's visible frame, display-local view points.
    let scrollArea: CGRect?
    /// The scroll area's vertical scroll value when Accessibility reported one.
    let scrollValue: Double?
    /// The app under the selection (auto-scroll's target).
    let pid: pid_t?
    /// The target window under the selection (auto-scroll's window-routed target).
    let windowID: CGWindowID?
    let appName: String?
    let windowTitle: String?
    /// Extra rows are measurement candidates only. They belong to the same
    /// window and must still be visible when the stream is created.
    var windowColumn: CGRect? = nil
    var keptAtdWindows: Set<Int> = []
  }

  /// Why ``start()`` could not start.
  enum StartError: Error, Equatable {
    /// The Screen Recording grant is missing or no longer matches this build.
    case screenRecordingDenied
    /// The display went, or the selection leaves nothing of it.
    case displayUnavailable
    case failed(String)
  }

  func discoverDisplay() async throws -> SCContentFilter {
    let content: SCShareableContent
    do {
      content = try await SCShareableContent.excludingDesktopWindows(
        false, onScreenWindowsOnly: true)
    } catch {
      throw Self.refusal(error)
    }
    guard let display = content.displays.first(where: { $0.displayID == target.displayID })
    else { throw StartError.displayUnavailable }
    return RecordingStreamSettings.filter(
      display: display, content: content, keeping: target.keptAtdWindows)
  }

  static func refusal(_ error: any Error) -> StartError {
    DisplayFreezer.isPermissionError(error)
      ? .screenRecordingDenied : .failed(error.localizedDescription)
  }
}
