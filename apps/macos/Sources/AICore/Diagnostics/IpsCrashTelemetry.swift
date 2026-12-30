import Foundation

/// Wire response fields of `GET /v1/telemetry/status` that the native shell acts on.
public nonisolated struct TelemetryStatus: Decodable, Equatable, Sendable {
  public let usageEnabled: Bool
  public let crashEnabled: Bool
  public let effectiveUsageActive: Bool
  public let effectiveCrashActive: Bool

  public init(
    usageEnabled: Bool,
    crashEnabled: Bool,
    effectiveUsageActive: Bool,
    effectiveCrashActive: Bool
  ) {
    self.usageEnabled = usageEnabled
    self.crashEnabled = crashEnabled
    self.effectiveUsageActive = effectiveUsageActive
    self.effectiveCrashActive = effectiveCrashActive
  }
}

/// One allowlisted Mach-O crash frame matching `TelemetryCrashFrameSchema`.
public nonisolated struct ShellTelemetryCrashFrame: Codable, Equatable, Sendable {
  public let frameIndex: Int
  public let imageName: String
  public let imageUuid: String
  public let imageOffset: Int

  public init(frameIndex: Int, imageName: String, imageUuid: String, imageOffset: Int) {
    self.frameIndex = frameIndex
    self.imageName = imageName
    self.imageUuid = imageUuid
    self.imageOffset = imageOffset
  }
}

/// Closed payload for the `crash.ips_summary` shell telemetry event (`POST /v1/admin/telemetry/events`).
public nonisolated struct ShellTelemetryCrashPayload: Encodable, Equatable, Sendable {
  public let kind: String
  public let event: String
  public let reportId: String
  public let processName: String
  public let arch: String
  public let appVersion: String
  public let buildVersion: String
  public let osVersion: String
  public let exceptionType: String?
  public let signal: String?
  public let terminationNamespace: String?
  public let terminationCode: Int?
  public let frames: [ShellTelemetryCrashFrame]

  public init(
    reportId: String,
    processName: String,
    arch: String,
    appVersion: String,
    buildVersion: String,
    osVersion: String,
    exceptionType: String? = nil,
    signal: String? = nil,
    terminationNamespace: String? = nil,
    terminationCode: Int? = nil,
    frames: [ShellTelemetryCrashFrame]
  ) {
    self.kind = "crash"
    self.event = "crash.ips_summary"
    self.reportId = reportId
    self.processName = processName
    self.arch = arch
    self.appVersion = appVersion
    self.buildVersion = buildVersion
    self.osVersion = osVersion
    self.exceptionType = exceptionType
    self.signal = signal
    self.terminationNamespace = terminationNamespace
    self.terminationCode = terminationCode
    self.frames = frames
  }
}

/// Closed union of events accepted by `POST /v1/admin/telemetry/events`.
public nonisolated enum ShellTelemetryEvent: Encodable, Equatable, Sendable {
  case shellStarted(arch: String, appVersion: String, buildVersion: String, osVersion: String)
  case webContentRecovered(
    arch: String, appVersion: String, buildVersion: String, osVersion: String)
  case crashIpsSummary(ShellTelemetryCrashPayload)

  private static let maxFrames = 32
  private static let maxFrameIndex = 63
  private static let maxImageOffset = 2_147_483_647
  private static let maxSafeJSInteger: Int64 = 9_007_199_254_740_991

  private struct SimpleEvent: Encodable {
    let kind: String
    let event: String
    let arch: String
    let appVersion: String
    let buildVersion: String
    let osVersion: String
  }

  public func encode(to encoder: any Encoder) throws {
    switch self {
    case .shellStarted(let arch, let appVersion, let buildVersion, let osVersion):
      try SimpleEvent(
        kind: "usage",
        event: "shell.started",
        arch: arch,
        appVersion: appVersion,
        buildVersion: buildVersion,
        osVersion: osVersion
      ).encode(to: encoder)
    case .webContentRecovered(let arch, let appVersion, let buildVersion, let osVersion):
      try SimpleEvent(
        kind: "crash",
        event: "shell.webcontent_recovered",
        arch: arch,
        appVersion: appVersion,
        buildVersion: buildVersion,
        osVersion: osVersion
      ).encode(to: encoder)
    case .crashIpsSummary(let payload):
      try payload.encode(to: encoder)
    }
  }

  /// Projects a parsed `.ips` v2 summary into a schema-validated `crash.ips_summary` event.
  public static func fromIpsReport(
    _ report: IpsCrashSummarizer.IpsReportSummary,
    fallbackOSVersion: String = IpsCrashSummarizer.currentOSVersion()
  ) -> ShellTelemetryEvent? {
    guard report.processName == "Atd" || report.processName == "atd-computer-driver" else {
      return nil
    }
    guard isValidReportId(report.reportId) else { return nil }
    let arch =
      report.arch == "arm64" || report.arch == "x64"
      ? report.arch : IpsCrashSummarizer.normalizeArch(report.arch)
    let appVersion = IpsCrashSummarizer.sanitizeVersionString(report.appVersion) ?? "0.0.0"
    let buildVersion = IpsCrashSummarizer.sanitizeVersionString(report.buildVersion) ?? appVersion
    let osVersion =
      IpsCrashSummarizer.sanitizeVersionString(report.osVersion)
      ?? IpsCrashSummarizer.sanitizeVersionString(fallbackOSVersion)
      ?? "macOS-unknown"

    let exceptionType = IpsCrashSummarizer.validateCodeToken(report.exceptionType)
    let signal = IpsCrashSummarizer.validateCodeToken(report.signal)
    let terminationNamespace = IpsCrashSummarizer.validateCodeToken(report.terminationNamespace)
    let terminationCode: Int? =
      if let code = report.terminationCode, (-maxSafeJSInteger...maxSafeJSInteger).contains(code) {
        Int(code)
      } else {
        nil
      }

    var telemetryFrames: [ShellTelemetryCrashFrame] = []
    telemetryFrames.reserveCapacity(min(maxFrames, report.appFrames.count))
    for frame in report.appFrames {
      guard telemetryFrames.count < maxFrames else { break }
      guard (0...maxFrameIndex).contains(frame.frameIndex),
        IpsCrashSummarizer.allowedImageNames.contains(frame.imageName),
        let uuid = IpsCrashSummarizer.validateImageUuid(frame.imageUuid),
        (0...maxImageOffset).contains(frame.imageOffset)
      else { continue }
      telemetryFrames.append(
        ShellTelemetryCrashFrame(
          frameIndex: frame.frameIndex,
          imageName: frame.imageName,
          imageUuid: uuid,
          imageOffset: frame.imageOffset))
    }

    return .crashIpsSummary(
      ShellTelemetryCrashPayload(
        reportId: report.reportId,
        processName: report.processName,
        arch: arch,
        appVersion: appVersion,
        buildVersion: buildVersion,
        osVersion: osVersion,
        exceptionType: exceptionType,
        signal: signal,
        terminationNamespace: terminationNamespace,
        terminationCode: terminationCode,
        frames: telemetryFrames))
  }

  private static func isValidReportId(_ id: String) -> Bool {
    guard (16...64).contains(id.count) else { return false }
    return id.unicodeScalars.allSatisfy {
      ($0.value >= 0x30 && $0.value <= 0x39) || ($0.value >= 0x61 && $0.value <= 0x66)
    }
  }
}

/// Wire body of `POST /v1/admin/telemetry/events`.
public nonisolated struct ShellTelemetryBatchRequest: Encodable, Equatable, Sendable {
  public let events: [ShellTelemetryEvent]

  public init(events: [ShellTelemetryEvent]) {
    self.events = events
  }
}

/// Wire response of `POST /v1/admin/telemetry/events`.
public nonisolated struct ShellTelemetryBatchResponse: Decodable, Equatable, Sendable {
  public let accepted: Int

  public init(accepted: Int) {
    self.accepted = accepted
  }
}

/// Bounded local deduplication cursor for opt-in `.ips` crash summaries.
public nonisolated struct IpsCrashCursor: Codable, Equatable, Sendable {
  public let schemaVersion: Int
  public let lastScannedAt: String
  public let reportedIds: [String]

  public static let empty = IpsCrashCursor(schemaVersion: 1, lastScannedAt: "", reportedIds: [])

  public init(schemaVersion: Int = 1, lastScannedAt: String, reportedIds: [String]) {
    self.schemaVersion = schemaVersion
    self.lastScannedAt = lastScannedAt
    self.reportedIds = reportedIds
  }

  /// Appends unseen report IDs, keeping at most the `maxEntries` most recent IDs.
  public func recording(
    _ newIds: [String],
    scannedAt: String,
    maxEntries: Int = IpsCrashCursorStore.maxReportedIds
  ) -> IpsCrashCursor {
    let limit = max(1, maxEntries)
    var merged = reportedIds
    var seen = Set(reportedIds)
    for id in newIds where !id.isEmpty && seen.insert(id).inserted {
      merged.append(id)
    }
    if merged.count > limit {
      merged = Array(merged.suffix(limit))
    }
    return IpsCrashCursor(schemaVersion: 1, lastScannedAt: scannedAt, reportedIds: merged)
  }
}

/// Atomic persistence for ``IpsCrashCursor`` inside the shell's service data directory.
public nonisolated enum IpsCrashCursorStore {
  public static let maxReportedIds = 50
  public static let fileName = "telemetry-crash-cursor.json"

  public static func defaultURL(in dataDirectory: URL) -> URL {
    dataDirectory.appending(path: fileName, directoryHint: .notDirectory)
  }

  public static func load(from url: URL) -> IpsCrashCursor {
    guard let data = try? Data(contentsOf: url),
      data.count <= 32_768,
      let cursor = try? JSONDecoder().decode(IpsCrashCursor.self, from: data),
      cursor.schemaVersion == 1
    else { return .empty }
    return IpsCrashCursor(
      schemaVersion: 1,
      lastScannedAt: cursor.lastScannedAt,
      reportedIds: Array(cursor.reportedIds.suffix(maxReportedIds)))
  }

  public static func save(_ cursor: IpsCrashCursor, to url: URL) throws {
    let bounded = IpsCrashCursor(
      schemaVersion: 1,
      lastScannedAt: cursor.lastScannedAt,
      reportedIds: Array(cursor.reportedIds.suffix(maxReportedIds)))
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let data = try encoder.encode(bounded)
    let parent = url.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
    try data.write(to: url, options: .atomic)
  }

  /// Removes the cursor file when present without creating any directories.
  public static func clear(at url: URL) {
    try? FileManager.default.removeItem(at: url)
  }
}
