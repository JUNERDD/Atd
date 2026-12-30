import AICore
import Foundation

nonisolated extension ShellClient {
  /// Maximum events accepted in one `POST /v1/admin/telemetry/events` batch.
  public static let maxTelemetryBatchEvents = 20
  /// Maximum wire payload accepted from `GET /v1/telemetry/status` (`256 KiB`).
  public static let maxTelemetryStatusBytes = 262_144

  /// `GET /v1/telemetry/status`: reads the service's current opt-in and effective-active
  /// telemetry state. The native shell never touches `~/Library/Logs/DiagnosticReports` unless
  /// this endpoint explicitly reports `crashEnabled == true && effectiveCrashActive == true`.
  @concurrent
  public func telemetryStatus(timeout: TimeInterval = 3.0) async throws -> TelemetryStatus {
    let response = try await send("GET", "/v1/telemetry/status", timeout: timeout)
    guard response.data.count <= Self.maxTelemetryStatusBytes else {
      throw ShellClientError.invalidResponse
    }
    return try JSONDecoder().decode(TelemetryStatus.self, from: response.data)
  }

  /// `POST /v1/admin/telemetry/events` (`SHELL_ROUTE`): submits 1..20 allowlisted shell telemetry
  /// events to the local agent service and returns the accepted count.
  @discardableResult
  @concurrent
  public func postTelemetryEvents(
    _ events: [ShellTelemetryEvent],
    timeout: TimeInterval = 5.0
  ) async throws -> Int {
    guard (1...Self.maxTelemetryBatchEvents).contains(events.count) else {
      throw ShellClientError.invalidArgument(
        "Telemetry batch takes 1 to \(Self.maxTelemetryBatchEvents) events.")
    }
    let body = try JSONEncoder().encode(ShellTelemetryBatchRequest(events: events))
    let response = try await send(
      "POST", "/v1/admin/telemetry/events", body: body, contentType: "application/json",
      timeout: timeout)
    return try JSONDecoder().decode(ShellTelemetryBatchResponse.self, from: response.data).accepted
  }
}
