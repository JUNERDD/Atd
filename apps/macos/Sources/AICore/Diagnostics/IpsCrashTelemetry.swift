import Foundation

/// A missing or inactive grant never enables collection. Only the local service learns
/// `sinceMs` on submission so it can reject results from an earlier consent period.
public nonisolated struct TelemetryStatus: Decodable, Sendable {
  private let usageEnabled: Bool
  private let performanceEnabled: Bool
  private let advancedEnabled: Bool
  private let crashEnabled: Bool
  private let effectiveUsageActive: Bool
  private let effectivePerformanceActive: Bool
  private let effectiveAdvancedActive: Bool
  private let effectiveCrashActive: Bool
  private let usageSinceMs: Int64?
  private let performanceSinceMs: Int64?
  private let advancedSinceMs: Int64?
  private let crashSinceMs: Int64?

  public var usage: Int64? { usageEnabled && effectiveUsageActive ? usageSinceMs : nil }
  public var performance: Int64? {
    performanceEnabled && effectivePerformanceActive ? performanceSinceMs : nil
  }
  public var advanced: Int64? { advancedEnabled && effectiveAdvancedActive ? advancedSinceMs : nil }
  public var crash: Int64? { crashEnabled && effectiveCrashActive ? crashSinceMs : nil }
}

/// Closed shell inputs to the local service. No incident ID, stack, version, or user data
/// is part of a submission. The service owns the mapping to consent categories.
public nonisolated struct ShellTelemetryEvent: Encodable, Sendable {
  public enum UpdateAction: String, Sendable { case check, install }
  public enum Download: String, Sendable { case completed, failed, interrupted }
  public enum Process: String, Sendable { case app, driver }
  public enum Capture: String, Sendable {
    case screenshot, recording, cancelled, denied, failed
    case longScreenshot = "long_screenshot"
  }
  public enum Recording: String, Sendable { case completed, failed, cancelled }
  public enum OCR: String, Sendable { case completed, failed }
  public enum Selection: String, Sendable { case ask, command }
  public enum Approval: String, Sendable { case approved, denied }

  public enum Timing: String, Sendable {
    case freeze = "capture_freeze"
    case ocr = "capture_ocr_duration"
  }

  public enum Advanced: Sendable {
    case capture(Capture)
    case recording(Recording)
    case ocr(OCR)
    case selection(Selection)
    case approval(Approval)
  }

  public enum Measurement: Sendable {
    case shellStarted
    case updateAction(UpdateAction)
    case updateDownload(Download)
    case webContentRecovered
    case webContentExhausted
    case nativeCrash(Process)
    case advanced(Advanced)
    case elapsed(Timing, milliseconds: UInt64, advancedSinceMs: Int64)
  }

  private let event: String
  private let bucket: String
  private let sinceMs: Int64
  private let advancedSinceMs: Int64?

  public init(_ measurement: Measurement, sinceMs: Int64) {
    self.sinceMs = sinceMs
    if case .elapsed(_, _, let advancedSinceMs) = measurement {
      self.advancedSinceMs = advancedSinceMs
    } else {
      self.advancedSinceMs = nil
    }
    let pair: (String, String) =
      switch measurement {
      case .shellStarted: ("shell_started", "count")
      case .updateAction(let action): ("update_action", action.rawValue)
      case .updateDownload(let outcome): ("update_download", outcome.rawValue)
      case .webContentRecovered: ("webcontent_recovered", "count")
      case .webContentExhausted: ("webcontent_exhausted", "count")
      case .nativeCrash(let process): ("native_crash", process.rawValue)
      case .elapsed(let timing, let ms, _): (timing.rawValue, Self.durationBucket(ms))
      case .advanced(.capture(let outcome)): ("capture_session", outcome.rawValue)
      case .advanced(.recording(let outcome)): ("recording", outcome.rawValue)
      case .advanced(.ocr(let outcome)): ("capture_ocr", outcome.rawValue)
      case .advanced(.selection(let action)): ("selection_action", action.rawValue)
      case .advanced(.approval(let outcome)): ("native_approval", outcome.rawValue)
      }
    (event, bucket) = pair
  }

  /// Same millisecond boundaries as the service. Only the bucket crosses the relay.
  private static func durationBucket(_ ms: UInt64) -> String {
    switch ms {
    case ..<250: "under_250ms"
    case ..<1_000: "250ms_to_1s"
    case ..<5_000: "1s_to_5s"
    case ..<30_000: "5s_to_30s"
    case ..<120_000: "30s_to_2m"
    default: "over_2m"
    }
  }
}

public nonisolated struct ShellTelemetryBatchRequest: Encodable, Sendable {
  public let events: [ShellTelemetryEvent]

  public init(events: [ShellTelemetryEvent]) {
    self.events = events
  }
}

public nonisolated struct ShellTelemetryBatchResponse: Decodable, Sendable {
  public let accepted: Int
}
