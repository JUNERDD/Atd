import AICore
import AIRelay
import AppKit
import OSLog

/// The windows that host the renderer.
public enum WebViewRole: String, Sendable {
  case clipboard
  case panel
  case settings
  case onboarding
  /// A generative view's window (`view.open`).
  case view
}

/// Where the shell's renderer and service come from (decision Q10), chosen once per build:
/// - **Debug** connects to what `pnpm dev` runs: the service of the development data directory
///   (never started, replaced or stopped here) and the Vite dev server for renderer files.
/// - **Release** serves the bundled renderer and supervises the bundled service, which logs to
///   `~/Library/Logs/AI`.
///
/// `AI_AGENT_DATA_DIR` overrides the data directory in both; in Debug `AI_RENDERER_DEV_ORIGIN`
/// overrides the dev server origin (`http://127.0.0.1:5181`), for isolated runs.
public final class ShellServices {
  public static let devOriginVariable = "AI_RENDERER_DEV_ORIGIN"
  public static let defaultDevOrigin = "http://127.0.0.1:5181"

  public let link: ServiceLink
  public let renderer: RendererSource
  public let dataDirectory: URL
  public let decisionRings: ShellDecisionRings
  public let shellLog: ShellLogWriter
  public let chromeExtensionLog: ChromeExtensionLogWriter
  let supervisor: ServiceSupervisor?
  let logDirectory: URL?
  let liveProbes = LiveProbeCoordinator()
  let telemetry: ShellTelemetryReporter
  var diagnosticsTemporaryDirectoryURL = FileManager.default.temporaryDirectory
  var nativeDiagnosticsConsentOverrideForTesting: (() async -> Bool?)?
  private var cachedSchemeHandler: RendererSchemeHandler?
  private var linkResolutionObservation: ServiceLinkObservation?
  private var devAvailabilityObservers: [UUID: () -> Void] = [:]
  /// One handler serves every window's web view and every rebuild of them.
  var schemeHandler: RendererSchemeHandler {
    if let existing = cachedSchemeHandler { return existing }
    let created = RendererSchemeHandler(
      renderer: renderer, link: link, decisionRing: decisionRings.relaySupervisor)
    created.onDevRendererAvailabilityChange = { [weak self, weak created] in
      guard let self else { return }
      if let unreachable = created?.isDevRendererUnreachable {
        self.shellLog.enqueue(
          level: unreachable ? .error : .info,
          category: "relay",
          message: unreachable ? "dev_renderer_unreachable" : "dev_renderer_recovered")
      }
      for observer in self.devAvailabilityObservers.values { observer() }
    }
    cachedSchemeHandler = created
    return created
  }
  /// Generative views' documents, for the same web views.
  private(set) lazy var viewSchemeHandler = ViewSchemeHandler(link: link)

  var isDevelopment: Bool { supervisor == nil }
  var isDevRendererUnreachable: Bool { cachedSchemeHandler?.isDevRendererUnreachable ?? false }
  var devServerOrigin: DevServerOrigin? {
    if case .devServer(let origin) = renderer { return origin }
    return nil
  }

  func observeDevRendererAvailability(_ observer: @escaping () -> Void) -> UUID {
    let id = UUID()
    devAvailabilityObservers[id] = observer
    return id
  }

  func removeDevRendererAvailabilityObserver(_ id: UUID) {
    devAvailabilityObservers.removeValue(forKey: id)
  }

  private init(
    source: any ServiceEndpointSource,
    renderer: RendererSource,
    dataDirectory: URL,
    supervisor: ServiceSupervisor?,
    logDirectory: URL?,
    decisionRings: ShellDecisionRings,
    shellLog: ShellLogWriter,
    chromeExtensionLog: ChromeExtensionLogWriter
  ) {
    link = ServiceLink(source: source)
    self.renderer = renderer
    self.dataDirectory = dataDirectory
    self.supervisor = supervisor
    self.logDirectory = logDirectory
    self.decisionRings = decisionRings
    self.shellLog = shellLog
    self.chromeExtensionLog = chromeExtensionLog
    self.telemetry = ShellTelemetryReporter(link: link, dataDirectory: dataDirectory)
    linkResolutionObservation = link.observeResolutionChanges { [weak self] _ in
      guard let self else { return }
      for observer in self.devAvailabilityObservers.values { observer() }
    }
  }

  /// The services of this build configuration.
  public static func forThisBuild(
    environment: [String: String] = ProcessInfo.processInfo.environment,
    home: URL = FileManager.default.homeDirectoryForCurrentUser
  ) -> ShellServices {
    #if DEBUG
      development(environment: environment, home: home)
    #else
      bundled(
        resources: Bundle.main.resourceURL ?? Bundle.main.bundleURL, environment: environment,
        home: home)
    #endif
  }

  public static func development(environment: [String: String], home: URL) -> ShellServices {
    let raw = environment[devOriginVariable] ?? defaultDevOrigin
    guard let url = URL(string: raw), let origin = DevServerOrigin(url) else {
      preconditionFailure("\(devOriginVariable) must be a loopback http origin, not \(raw).")
    }
    let data = ServiceDataDirectory.resolve(environment: environment, home: home, development: true)
    let rings = ShellDecisionRings()
    let shellLog = ShellLogWriter(
      logFileURL: ShellLogWriter.defaultLogURL(
        dataDirectory: data, homeDirectory: home, isDevelopment: true))
    let chromeExtensionLog = ChromeExtensionLogWriter(
      logFileURL: ChromeExtensionLogWriter.defaultLogURL(
        dataDirectory: data, homeDirectory: home, isDevelopment: true))
    return ShellServices(
      source: DevelopmentServiceSource(dataDirectory: data),
      renderer: .devServer(origin),
      dataDirectory: data,
      supervisor: nil,
      logDirectory: nil,
      decisionRings: rings,
      shellLog: shellLog,
      chromeExtensionLog: chromeExtensionLog)
  }

  public static func bundled(resources: URL, environment: [String: String], home: URL)
    -> ShellServices
  {
    let data = ServiceDataDirectory.resolve(
      environment: environment, home: home, development: false)
    let logs = home.appending(path: "Library/Logs/AI", directoryHint: .isDirectory)
    let rings = ShellDecisionRings()
    let shellLog = ShellLogWriter(
      logFileURL: ShellLogWriter.defaultLogURL(
        dataDirectory: data, homeDirectory: home, isDevelopment: false))
    let chromeExtensionLog = ChromeExtensionLogWriter(
      logFileURL: ChromeExtensionLogWriter.defaultLogURL(
        dataDirectory: data, homeDirectory: home, isDevelopment: false))
    let supervisor = ServiceSupervisor(
      plan: ServiceLaunchPlan(resources: resources, dataDirectory: data),
      logDirectory: logs,
      decisionRing: rings.relaySupervisor)
    return ShellServices(
      source: supervisor,
      renderer: .bundle(resources.appending(path: "renderer", directoryHint: .isDirectory)),
      dataDirectory: data,
      supervisor: supervisor,
      logDirectory: logs,
      decisionRings: rings,
      shellLog: shellLog,
      chromeExtensionLog: chromeExtensionLog)
  }

  /// Brings the supervised service up (Release); Debug only connects.
  func start() {
    guard let supervisor else { return }
    Task { await supervisor.start() }
  }

  /// The menu's Restart Service; also the way back after automatic restarts gave up.
  func restart() async throws {
    guard let supervisor else {
      throw ShellServiceError(ShellStrings.shared.text(.errorDevelopmentRestart))
    }
    await supervisor.restart()
    switch supervisor.state {
    case .unavailable(.failed(let detail)): throw ShellServiceError(detail)
    case .unavailable:
      throw ShellServiceError(ShellStrings.shared.text(.errorRestartServiceMessage))
    default: break
    }
  }

  /// Shows the service's log file in Finder.
  func revealLogs() throws {
    guard let logDirectory else {
      throw ShellServiceError(ShellStrings.shared.text(.errorDevelopmentLogs))
    }
    let log = logDirectory.appending(path: ServiceLogRotation.current)
    guard FileManager.default.fileExists(atPath: log.path(percentEncoded: false)) else {
      throw ShellServiceError(ShellStrings.shared.text(.errorShowLogsMessage))
    }
    NSWorkspace.shared.activateFileViewerSelecting([log])
  }

  /// A committed quit: disarms live probes, stops the supervised service, and flushes/closes
  /// `shell.log`. Debug leaves the development service running.
  func stopForQuit() async {
    telemetry.stop()
    liveProbes.stop()
    await supervisor?.stop()
    shellLog.close(timeout: .milliseconds(500))
    chromeExtensionLog.close(timeout: .milliseconds(500))
  }

  /// Pre-scrubbed context consumed by ``WindowRecoveryView``.
  func recoveryServiceContext() -> WindowRecoveryView.ServiceContext {
    if let supervisor {
      let unavailable: ServiceUnavailable? =
        switch supervisor.state {
        case .unavailable(let reason): reason
        case .starting, .restarting: .starting
        case .idle, .running: nil
        }
      return WindowRecoveryView.ServiceContext(
        isDevelopment: false,
        unavailable: unavailable,
        lastFailureSummary: supervisor.lastFailureSummary)
    }
    let unavailable: ServiceUnavailable? =
      switch ServiceDiscovery.read(dataDirectory: dataDirectory) {
      case .success:
        nil
      case .failure(.notRunning), .failure(.stale):
        .developmentServiceNotRunning
      case .failure(let err):
        .invalidEndpoint(err)
      }
    return WindowRecoveryView.ServiceContext(
      isDevelopment: true,
      devRendererUnreachable: isDevRendererUnreachable,
      unavailable: unavailable,
      lastFailureSummary: link.lastFailureSummary)
  }

  /// The shell's own client for the service as it is now.
  func client() async throws(ShellServiceError) -> ShellClient {
    switch await link.endpoint() {
    case .success(let endpoint): return ShellClient(endpoint: endpoint)
    case .failure: throw ShellServiceError("The agent service is not available.")
    }
  }
}

/// A service action that failed, with the message a menu alert or the page shows.
struct ShellServiceError: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}
