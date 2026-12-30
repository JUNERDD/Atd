import AICore
import AIRelay
import Foundation

/// Low-priority, strictly opt-in native telemetry reporter for the macOS shell.
///
/// Privacy invariants:
/// - Never opens, stats, or enumerates `~/Library/Logs/DiagnosticReports` unless `agent-service`
///   explicitly answers `crashEnabled == true && effectiveCrashActive == true` on
///   `GET /v1/telemetry/status`.
/// - Whenever `effectiveCrashActive` is observed `false` (including when `crashEnabled` is false),
///   clears the local crash deduplication cursor without touching `DiagnosticReports`.
/// - Runs HTTP requests and `.ips` scanning off `@MainActor` via `@concurrent` helpers and fails
///   silently so startup, UI responsiveness, and quit are never blocked.
final class ShellTelemetryReporter {
  private let link: ServiceLink
  private let dataDirectory: URL
  private let reportsDirectory: URL?
  private var shellStartedSent = false
  private var syncTask: Task<Void, Never>?
  private var syncAgain = false
  private var recoveryTasks: [UUID: Task<Void, Never>] = [:]
  private var isStopped = false

  init(link: ServiceLink, dataDirectory: URL, reportsDirectory: URL? = nil) {
    self.link = link
    self.dataDirectory = dataDirectory
    self.reportsDirectory = reportsDirectory
  }

  /// Called when the control stream connects to `agent-service`.
  func serviceDidConnect() {
    scheduleSync()
  }

  /// Called when `agent-service` announces a `settings` invalidation (e.g. toggling telemetry).
  func settingsInvalidated() {
    scheduleSync()
  }

  /// Reports one automatic WKWebView recovery after `webViewWebContentProcessDidTerminate`.
  /// Fire-and-forget; skips silently when disconnected or when crash telemetry is inactive.
  func reportWebContentRecovered() {
    guard !isStopped else { return }
    let link = self.link
    let arch = IpsCrashSummarizer.hostArch
    let appVersion = IpsCrashSummarizer.currentAppVersion()
    let buildVersion = IpsCrashSummarizer.currentBuildVersion(fallbackAppVersion: appVersion)
    let osVersion = IpsCrashSummarizer.currentOSVersion()
    let taskId = UUID()
    let task = Task(priority: .utility) { [weak self] in
      defer { self?.recoveryTasks[taskId] = nil }
      guard !Task.isCancelled, case .success(let endpoint) = await link.endpoint() else { return }
      guard !Task.isCancelled else { return }
      await Self.sendWebContentRecovered(
        endpoint: endpoint,
        arch: arch,
        appVersion: appVersion,
        buildVersion: buildVersion,
        osVersion: osVersion)
    }
    recoveryTasks[taskId] = task
  }

  /// Cancels any in-flight background telemetry tasks during app quit.
  func stop() {
    isStopped = true
    syncAgain = false
    syncTask?.cancel()
    syncTask = nil
    for task in recoveryTasks.values { task.cancel() }
    recoveryTasks.removeAll()
  }

  private func scheduleSync() {
    guard !isStopped else { return }
    guard syncTask == nil else {
      syncAgain = true
      return
    }
    syncTask = Task(priority: .utility) { [weak self] in
      guard let self else { return }
      repeat {
        self.syncAgain = false
        await self.syncOnce()
      } while self.syncAgain && !self.isStopped && !Task.isCancelled
      self.syncTask = nil
    }
  }

  private func syncOnce() async {
    guard !isStopped, !Task.isCancelled else { return }
    guard case .success(let endpoint) = await link.endpoint() else { return }
    guard !isStopped, !Task.isCancelled else { return }
    let alreadySentStart = shellStartedSent
    let dataDirectory = self.dataDirectory
    let reportsDirectory = self.reportsDirectory
    let arch = IpsCrashSummarizer.hostArch
    let appVersion = IpsCrashSummarizer.currentAppVersion()
    let buildVersion = IpsCrashSummarizer.currentBuildVersion(fallbackAppVersion: appVersion)
    let osVersion = IpsCrashSummarizer.currentOSVersion()

    let didSendStart = await Self.performSync(
      endpoint: endpoint,
      dataDirectory: dataDirectory,
      reportsDirectory: reportsDirectory,
      alreadySentStart: alreadySentStart,
      arch: arch,
      appVersion: appVersion,
      buildVersion: buildVersion,
      osVersion: osVersion)
    if didSendStart {
      shellStartedSent = true
    }
  }

  @concurrent
  private static func performSync(
    endpoint: ServiceEndpoint,
    dataDirectory: URL,
    reportsDirectory: URL?,
    alreadySentStart: Bool,
    arch: String,
    appVersion: String,
    buildVersion: String,
    osVersion: String
  ) async -> Bool {
    guard !Task.isCancelled else { return alreadySentStart }
    let client = ShellClient(endpoint: endpoint)
    guard let status = try? await client.telemetryStatus() else {
      return alreadySentStart
    }
    guard !Task.isCancelled else { return alreadySentStart }

    var sentStart = alreadySentStart
    if !sentStart && status.effectiveUsageActive {
      let event = ShellTelemetryEvent.shellStarted(
        arch: arch, appVersion: appVersion, buildVersion: buildVersion, osVersion: osVersion)
      if let accepted = try? await client.postTelemetryEvents([event]), accepted > 0 {
        sentStart = true
      }
    }

    guard !Task.isCancelled else { return sentStart }
    let cursorURL = IpsCrashCursorStore.defaultURL(in: dataDirectory)
    if status.crashEnabled && status.effectiveCrashActive {
      let cursor = IpsCrashCursorStore.load(from: cursorURL)
      let seenIds = Set(cursor.reportedIds)
      let now = Date()
      let summaries = IpsCrashSummarizer.collectSummaries(
        optedIn: true,
        reportsDirectory: reportsDirectory,
        now: now,
        dataDirectoryURL: dataDirectory,
        fallbackAppVersion: appVersion,
        fallbackOSVersion: osVersion)
      var pending: [(reportId: String, event: ShellTelemetryEvent)] = []
      pending.reserveCapacity(min(ShellClient.maxTelemetryBatchEvents, summaries.count))
      for summary in summaries {
        guard pending.count < ShellClient.maxTelemetryBatchEvents else { break }
        guard !seenIds.contains(summary.reportId),
          let event = ShellTelemetryEvent.fromIpsReport(summary, fallbackOSVersion: osVersion)
        else { continue }
        pending.append((summary.reportId, event))
      }
      if !pending.isEmpty, !Task.isCancelled,
        (try? await client.postTelemetryEvents(pending.map(\.event))) != nil
      {
        let updated = cursor.recording(
          pending.map(\.reportId), scannedAt: DiagnosticsTimestamp.iso8601UTC(now))
        try? IpsCrashCursorStore.save(updated, to: cursorURL)
      }
    } else {
      IpsCrashCursorStore.clear(at: cursorURL)
    }

    return sentStart
  }

  @concurrent
  private static func sendWebContentRecovered(
    endpoint: ServiceEndpoint,
    arch: String,
    appVersion: String,
    buildVersion: String,
    osVersion: String
  ) async {
    guard !Task.isCancelled else { return }
    let client = ShellClient(endpoint: endpoint)
    guard let status = try? await client.telemetryStatus(),
      status.crashEnabled,
      status.effectiveCrashActive,
      !Task.isCancelled
    else { return }
    let event = ShellTelemetryEvent.webContentRecovered(
      arch: arch, appVersion: appVersion, buildVersion: buildVersion, osVersion: osVersion)
    _ = try? await client.postTelemetryEvents([event])
  }
}
