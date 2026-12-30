import Foundation

/// Recent child `node` process exit record retained by `ServiceSupervisor` (`<= 10` entries).
public struct ServiceProcessExitRecord: Codable, Equatable, Sendable {
  public let recordedAt: String
  public let terminationStatus: Int32
  public let uncaughtSignal: Bool
  public let summary: String

  public init(
    recordedAt: String,
    terminationStatus: Int32,
    uncaughtSignal: Bool,
    summary: String
  ) {
    self.recordedAt = recordedAt
    self.terminationStatus = terminationStatus
    self.uncaughtSignal = uncaughtSignal
    self.summary = summary
  }
}

/// Strictly opt-in macOS `.ips` v2 crash report summarizer (`crashes/summary.json`, `04` §1.3 (5)).
///
/// - When `optedIn == false`, returns `.notOptedIn` immediately without opening, statting, or
///   enumerating `~/Library/Logs/DiagnosticReports`.
/// - When `optedIn == true`, inspects up to 5 recent (<= 7 days) `.ips` files matching
///   `^(Atd|atd-computer-driver)[-_.]`, resolves frame module names via
///   `usedImages[frame.imageIndex].name` against ``allowedImageNames``, NEVER copies
///   `usedImages[].path`, `asi`, `threadState`, args, or env, and scrubs the resulting JSON via
///   ``DiagnosticsScrubber``.
public nonisolated enum IpsCrashSummarizer {
  public static let maxReports = 5
  public static let maxReportAgeSeconds: TimeInterval = 7 * 86_400
  public static let maxInputReportBytes = 8 * 1_048_576  // 8 MiB (`B14`)
  public static let maxOutputBytes = 262_144  // 256 KiB

  /// Exact runtime Mach-O binary/module image allowlist (`AIMac` is a SwiftPM package name, not a
  /// Mach-O image, so it is intentionally excluded).
  public static let allowedImageNames: Set<String> = [
    "Atd",
    "atd-computer-driver",
    "AICore",
    "AIRelay",
    "AIShell",
    "AIComputerDriver",
    "AIWidgetModel",
    "AIWidgetRender",
  ]

  public struct CrashFrameSummary: Codable, Equatable, Sendable {
    public let frameIndex: Int
    public let imageName: String
    public let imageUuid: String?
    public let imageOffset: Int
    public let symbolLocation: Int?

    public init(
      frameIndex: Int,
      imageName: String,
      imageOffset: Int,
      symbolLocation: Int?,
      imageUuid: String? = nil
    ) {
      self.frameIndex = frameIndex
      self.imageName = imageName
      self.imageUuid = imageUuid
      self.imageOffset = imageOffset
      self.symbolLocation = symbolLocation
    }
  }

  public struct IpsReportSummary: Codable, Equatable, Sendable {
    public let reportId: String
    public let processName: String
    public let captureTime: String
    public let arch: String
    public let appVersion: String
    public let buildVersion: String
    public let osVersion: String?
    public let bugType: String?
    public let exceptionType: String?
    public let signal: String?
    public let terminationNamespace: String?
    public let terminationCode: Int64?
    public let faultingThread: Int?
    public let appFrames: [CrashFrameSummary]

    public init(
      processName: String,
      captureTime: String,
      bugType: String?,
      exceptionType: String?,
      signal: String?,
      terminationNamespace: String?,
      terminationCode: Int64?,
      faultingThread: Int?,
      appFrames: [CrashFrameSummary],
      reportId: String = "",
      arch: String = IpsCrashSummarizer.hostArch,
      appVersion: String = "0.0.0",
      buildVersion: String = "0.0.0",
      osVersion: String? = nil
    ) {
      self.reportId = reportId
      self.processName = processName
      self.captureTime = captureTime
      self.arch = arch
      self.appVersion = appVersion
      self.buildVersion = buildVersion
      self.osVersion = osVersion
      self.bugType = bugType
      self.exceptionType = exceptionType
      self.signal = signal
      self.terminationNamespace = terminationNamespace
      self.terminationCode = terminationCode
      self.faultingThread = faultingThread
      self.appFrames = appFrames
    }
  }

  public struct SummaryDocument: Codable, Equatable, Sendable {
    public let schemaVersion: Int
    public let generatedAt: String
    public let crashReports: [IpsReportSummary]
    public let recentServiceExits: [ServiceProcessExitRecord]

    public init(
      schemaVersion: Int = 1,
      generatedAt: String,
      crashReports: [IpsReportSummary],
      recentServiceExits: [ServiceProcessExitRecord]
    ) {
      self.schemaVersion = schemaVersion
      self.generatedAt = generatedAt
      self.crashReports = crashReports
      self.recentServiceExits = recentServiceExits
    }
  }

  public enum Outcome: Equatable, Sendable {
    case notOptedIn
    case scrubbed(DiagnosticsScrubber.ScrubbedFileOutcome)
  }

  public static func defaultReportsDirectory(
    homeDirectory: URL = FileManager.default.homeDirectoryForCurrentUser
  ) -> URL {
    homeDirectory.appending(path: "Library/Logs/DiagnosticReports", directoryHint: .isDirectory)
  }

  public static func summarize(
    optedIn: Bool,
    reportsDirectory: URL? = nil,
    recentServiceExits: [ServiceProcessExitRecord] = [],
    now: Date = Date(),
    anchors: DiagnosticsScrubber.EnvironmentAnchors = .current,
    dataDirectoryURL: URL? = nil
  ) -> Outcome {
    guard optedIn else { return .notOptedIn }
    let dir = reportsDirectory ?? defaultReportsDirectory()
    let collected = collectRecentReports(in: dir, now: now, dataDirectoryURL: dataDirectoryURL)
    if collected.reports.isEmpty && collected.allSkippedBySizeCap {
      return .scrubbed(
        .omitted(status: .omittedSizeCap, errorCode: .stagingCapExceeded, durationMs: 0))
    }

    let isoNow = DiagnosticsTimestamp.iso8601UTC(now)
    let trimmedExits = Array(recentServiceExits.suffix(10))
    let document = SummaryDocument(
      generatedAt: isoNow,
      crashReports: collected.reports,
      recentServiceExits: trimmedExits)

    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let rawJson = try? encoder.encode(document), rawJson.count <= maxOutputBytes else {
      return .scrubbed(
        .omitted(status: .omittedSizeCap, errorCode: .stagingCapExceeded, durationMs: 0))
    }
    let scrubbed = DiagnosticsScrubber.scrubFile(
      path: "crashes/summary.json",
      rawBytes: rawJson,
      kind: .json,
      anchors: anchors)
    return .scrubbed(scrubbed)
  }

  /// Collects recent parsed `.ips` v2 crash summaries ONLY when `optedIn == true`.
  ///
  /// When `optedIn == false`, returns `[]` immediately without opening, statting, or enumerating
  /// `~/Library/Logs/DiagnosticReports`.
  public static func collectSummaries(
    optedIn: Bool,
    reportsDirectory: URL? = nil,
    now: Date = Date(),
    dataDirectoryURL: URL? = nil,
    fallbackAppVersion: String? = nil,
    fallbackOSVersion: String? = nil
  ) -> [IpsReportSummary] {
    guard optedIn else { return [] }
    let dir = reportsDirectory ?? defaultReportsDirectory()
    return collectRecentReports(
      in: dir,
      now: now,
      dataDirectoryURL: dataDirectoryURL,
      fallbackAppVersion: fallbackAppVersion,
      fallbackOSVersion: fallbackOSVersion
    ).reports
  }

  private static func collectRecentReports(
    in directory: URL,
    now: Date,
    dataDirectoryURL: URL?,
    fallbackAppVersion: String? = nil,
    fallbackOSVersion: String? = nil
  ) -> (reports: [IpsReportSummary], allSkippedBySizeCap: Bool) {
    guard !DiagnosticsPathPolicy.isHardExcludedSource(directory, dataDirectoryURL: dataDirectoryURL)
    else { return ([], false) }
    let fm = FileManager.default
    guard
      let urls = try? fm.contentsOfDirectory(
        at: directory,
        includingPropertiesForKeys: [.contentModificationDateKey, .isRegularFileKey],
        options: [.skipsHiddenFiles])
    else { return ([], false) }

    let cutoff = now.addingTimeInterval(-maxReportAgeSeconds)
    let matching: [(url: URL, modified: Date)] = urls.compactMap { url in
      let name = url.lastPathComponent
      guard name.hasSuffix(".ips"), Self.matchesTargetFilename(name),
        let values = try? url.resourceValues(forKeys: [
          .contentModificationDateKey, .isRegularFileKey,
        ]),
        values.isRegularFile == true,
        let modified = values.contentModificationDate,
        modified >= cutoff
      else { return nil }
      return (url, modified)
    }
    guard !matching.isEmpty else { return ([], false) }

    let candidates = matching.sorted { $0.modified > $1.modified }.prefix(maxReports * 2)
    var reports: [IpsReportSummary] = []
    reports.reserveCapacity(min(maxReports, candidates.count))
    var oversizedCount = 0
    var otherSkipCount = 0

    for candidate in candidates {
      if reports.count >= maxReports { break }
      autoreleasepool {
        guard let handle = try? FileHandle(forReadingFrom: candidate.url) else {
          otherSkipCount += 1
          return
        }
        defer { try? handle.close() }
        let fileSize = (try? handle.seekToEnd()) ?? 0
        if fileSize > UInt64(maxInputReportBytes) {
          oversizedCount += 1
          return
        }
        try? handle.seek(toOffset: 0)
        guard let raw = try? handle.read(upToCount: maxInputReportBytes + 1) else {
          otherSkipCount += 1
          return
        }
        if raw.count > maxInputReportBytes {
          oversizedCount += 1
          return
        }
        if let summary = parseIpsV2(
          raw,
          fallbackAppVersion: fallbackAppVersion,
          fallbackOSVersion: fallbackOSVersion)
        {
          reports.append(summary)
        } else {
          otherSkipCount += 1
        }
      }
    }

    let allSkippedBySizeCap = reports.isEmpty && oversizedCount > 0 && otherSkipCount == 0
    return (reports, allSkippedBySizeCap)
  }

  private static func matchesTargetFilename(_ name: String) -> Bool {
    for prefix in [
      "Atd-", "Atd_", "Atd.", "atd-computer-driver-", "atd-computer-driver_",
      "atd-computer-driver.",
    ] {
      if name.hasPrefix(prefix) { return true }
    }
    return false
  }
}
