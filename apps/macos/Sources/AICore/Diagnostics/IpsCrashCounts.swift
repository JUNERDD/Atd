import Foundation

/// Only the crash's process category leaves the shell. Incident IDs are used locally
/// to identify already counted reports across restarts and are never included in events.
public nonisolated enum IpsCrashCounts {
  private struct Metadata: Decodable {
    let bugType: String
    let incidentId: UUID
    let bundleID: String?
    enum CodingKeys: String, CodingKey {
      case bugType = "bug_type"
      case incidentId = "incident_id"
      case bundleID
    }
  }

  private struct Report: Decodable {
    let procName: String
    let captureTime: String
    let coalitionName: String?
  }

  private struct Entry: Codable, Sendable {
    let id: String
    let day: Int
  }

  private struct Cursor: Codable, Sendable {
    let sinceMs: Int64
    let entries: [Entry]
  }

  public struct Pending: Sendable {
    public let events: [ShellTelemetryEvent]
    fileprivate let cursor: Data
    fileprivate let file: URL

    public func save() throws {
      try cursor.write(to: file, options: .atomic)
      try FileManager.default.setAttributes(
        [.posixPermissions: 0o600], ofItemAtPath: file.path(percentEncoded: false))
    }
  }

  private static func file(in directory: URL) -> URL {
    directory.appending(path: "telemetry-crash-cursor.json", directoryHint: .notDirectory)
  }

  public static func clear(in directory: URL) {
    try? FileManager.default.removeItem(at: file(in: directory))
  }

  /// Without an effective opt-in, remove any local cursor without touching DiagnosticReports.
  /// A report's modification date only narrows the scan. Apple's metadata timestamp is generated
  /// for tracking, so only the crash body's captureTime can establish that it occurred in scope.
  public static func pending(
    sinceMs: Int64?, dataDirectory: URL, reportsDirectory: URL?, now: Date = Date()
  ) -> Pending? {
    guard let sinceMs, sinceMs > 0 else {
      clear(in: dataDirectory)
      return nil
    }
    let since = Date(timeIntervalSince1970: Double(sinceMs) / 1_000)
    let cutoff = max(since, now.addingTimeInterval(-IpsCrashSummarizer.maxReportAgeSeconds))
    guard !Task.isCancelled, cutoff < now, let owner = Bundle.main.bundleIdentifier else {
      return nil
    }

    let url = file(in: dataDirectory)
    let decoder = JSONDecoder()
    var entries: [Entry] = []
    var pruned = false
    if let data = try? Data(contentsOf: url) {
      if data.count <= 32_768, let cursor = try? decoder.decode(Cursor.self, from: data),
        cursor.sinceMs == sinceMs
      {
        let earliestDay = Int(cutoff.timeIntervalSince1970 / 86_400)
        entries = cursor.entries.suffix(50).filter { $0.day >= earliestDay }
        pruned = entries.count != cursor.entries.count
      } else {
        clear(in: dataDirectory)
      }
    }
    var seen = Set(entries.map(\.id))
    let timestamp = DateFormatter()
    timestamp.locale = Locale(identifier: "en_US_POSIX")
    timestamp.dateFormat = "yyyy-MM-dd HH:mm:ss.SSSS Z"
    let reports = IpsCrashSummarizer.collectRecentReports(
      in: reportsDirectory ?? IpsCrashSummarizer.defaultReportsDirectory(),
      cutoff: cutoff, dataDirectoryURL: dataDirectory
    ) { bytes -> (Entry, ShellTelemetryEvent.Process)? in
      guard let line = bytes.firstIndex(of: 0x0A),
        let meta = try? decoder.decode(Metadata.self, from: bytes[..<line]),
        meta.bugType == "309",
        let report = try? decoder.decode(Report.self, from: bytes[(line + 1)...]),
        let date = timestamp.date(from: report.captureTime), date > cutoff, date <= now
      else { return nil }
      let process: ShellTelemetryEvent.Process
      // Release and Debug share executable names. The driver is a command-line tool
      // launched in the host's process coalition, without an app bundle of its own.
      switch report.procName {
      case "Atd" where meta.bundleID == owner: process = .app
      case "atd-computer-driver" where report.coalitionName == owner: process = .driver
      default: return nil
      }
      let key = IpsCrashSummarizer.computeReportId(
        processName: report.procName, captureTime: report.captureTime,
        incidentId: meta.incidentId.uuidString)
      guard seen.insert(key).inserted else { return nil }
      return (Entry(id: key, day: Int(date.timeIntervalSince1970 / 86_400)), process)
    }.reports
    guard !Task.isCancelled else { return nil }
    if reports.isEmpty {
      guard pruned else { return nil }
      if entries.isEmpty {
        clear(in: dataDirectory)
        return nil
      }
    }
    entries.append(contentsOf: reports.reversed().map { $0.0 })
    let updated = Cursor(sinceMs: sinceMs, entries: Array(entries.suffix(50)))
    guard let data = try? JSONEncoder().encode(updated) else { return nil }
    return Pending(
      events: reports.map { ShellTelemetryEvent(.nativeCrash($0.1), sinceMs: sinceMs) },
      cursor: data, file: url)
  }
}
