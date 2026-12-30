import AICore
import AIRelay
import Foundation

/// Local requests only, armed by the service on connect and disarmed on settings changes or
/// disconnect. Asynchronous operations capture the consent in effect at their start, then the
/// service checks that same consent again when accepting a result.
final class ShellTelemetryReporter {
  typealias AdvancedObservation = (ShellTelemetryEvent.Advanced) -> Void
  typealias DownloadObservation = (ShellTelemetryEvent.Download) -> Void

  private let link: ServiceLink
  private let dataDirectory: URL
  private let reportsDirectory: URL?
  private let startedMs = Int64(Date.now.timeIntervalSince1970 * 1_000)
  private var status: TelemetryStatus?
  private var shellStartChecked = false
  private var syncTask: Task<Void, Never>?
  private var submissions: [UUID: Task<Void, Never>] = [:]
  private var isStopped = false
  private var scanOnConnect = false

  init(link: ServiceLink, dataDirectory: URL, reportsDirectory: URL? = nil) {
    self.link = link
    self.dataDirectory = dataDirectory
    self.reportsDirectory = reportsDirectory
  }

  func serviceDidConnect() {
    scanOnConnect = true
    settingsInvalidated()
  }

  func serviceDidDisconnect() {
    scanOnConnect = false
    disarm()
  }

  private func disarm() {
    status = nil
    syncTask?.cancel()
    for task in submissions.values { task.cancel() }
    submissions.removeAll()
  }

  func stop() {
    isStopped = true
    disarm()
  }

  /// Serialize cursor reads and writes, even if a settings invalidation interrupts a scan.
  func settingsInvalidated() {
    guard !isStopped else { return }
    disarm()
    let previous = syncTask
    syncTask = Task(priority: .utility) { [weak self] in
      await previous?.value
      guard let self, !Task.isCancelled, case .success(let endpoint) = await link.endpoint(),
        !Task.isCancelled
      else { return }
      let client = ShellClient(endpoint: endpoint)
      guard let fresh = try? await client.telemetryStatus(), !Task.isCancelled else { return }
      status = fresh
      if !shellStartChecked {
        shellStartChecked = true
        if let since = fresh.usage, since < startedMs {
          submit(.shellStarted, sinceMs: since)
        }
      }
      if scanOnConnect || fresh.crash == nil {
        await Self.syncCrashes(
          client: client, sinceMs: fresh.crash, dataDirectory: dataDirectory,
          reportsDirectory: reportsDirectory)
        if !Task.isCancelled { scanOnConnect = false }
      }
    }
  }

  func advanced() -> AdvancedObservation? {
    guard let since = status?.advanced else { return nil }
    return { [weak self] value in
      guard self?.status?.advanced == since else { return }
      self?.submit(.advanced(value), sinceMs: since)
    }
  }

  /// Even a duration bucket reveals use of capture or OCR, so both grants must span the work.
  func captureTiming(_ timing: ShellTelemetryEvent.Timing) -> ((UInt64) -> Void)? {
    guard let since = status?.performance, let advanced = status?.advanced else { return nil }
    return { [weak self] elapsedMs in
      guard self?.status?.performance == since, self?.status?.advanced == advanced else { return }
      self?.submit(
        .elapsed(timing, milliseconds: elapsedMs, advancedSinceMs: advanced), sinceMs: since)
    }
  }

  func updateDownload() -> DownloadObservation? {
    guard let since = status?.usage else { return nil }
    return { [weak self] value in
      guard self?.status?.usage == since else { return }
      self?.submit(.updateDownload(value), sinceMs: since)
    }
  }

  func reportUpdateAction(_ action: ShellTelemetryEvent.UpdateAction) {
    guard let since = status?.usage else { return }
    submit(.updateAction(action), sinceMs: since)
  }

  func reportWebContentRecovery(exhausted: Bool) {
    guard let since = status?.crash else { return }
    submit(exhausted ? .webContentExhausted : .webContentRecovered, sinceMs: since)
  }

  private func submit(_ measurement: ShellTelemetryEvent.Measurement, sinceMs: Int64) {
    guard !isStopped, submissions.count < ShellClient.maxTelemetryBatchEvents else { return }
    let event = ShellTelemetryEvent(measurement, sinceMs: sinceMs)
    let id = UUID()
    submissions[id] = Task(priority: .utility) { [weak self, link] in
      defer { self?.submissions[id] = nil }
      guard !Task.isCancelled, case .success(let endpoint) = await link.endpoint(),
        !Task.isCancelled
      else { return }
      _ = try? await ShellClient(endpoint: endpoint).postTelemetryEvents([event])
    }
  }

  @concurrent
  private static func syncCrashes(
    client: ShellClient, sinceMs: Int64?, dataDirectory: URL, reportsDirectory: URL?
  ) async {
    guard !Task.isCancelled,
      let pending = IpsCrashCounts.pending(
        sinceMs: sinceMs, dataDirectory: dataDirectory, reportsDirectory: reportsDirectory),
      !Task.isCancelled
    else { return }
    // Advance the local cursor before posting. A lost acknowledgement or a partial rejection
    // at the daily limit must never replay the same incident on the next connection.
    do {
      try pending.save()
    } catch {
      return
    }
    // Revocation also unlinks the cursor in the service. Cover a save racing that unlink.
    guard let current = try? await client.telemetryStatus(), current.crash == sinceMs else {
      IpsCrashCounts.clear(in: dataDirectory)
      return
    }
    guard !Task.isCancelled, !pending.events.isEmpty else { return }
    _ = try? await client.postTelemetryEvents(pending.events)
  }
}
