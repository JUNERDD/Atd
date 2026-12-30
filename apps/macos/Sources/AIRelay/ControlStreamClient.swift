import AICore
import Foundation

/// Serves the shell modules' calls the service forwards (``ShellCall``): the window side of the
/// shell (panels, pasteboard, selection, prompts). Called on the main actor, possibly for several
/// calls at once.
public protocol ShellModuleServing: AnyObject {
  /// The modules and ops this shell serves; declared on every connection.
  var declaredModules: [ShellModuleId: [ShellOpId]] { get }
  /// Serves one call to its answer. Cancelling the task that awaits it means the call ended
  /// (`capability.cancel`, or its connection closed): an open panel or prompt closes.
  func serve(_ call: ShellCall) async -> Result<JSONValue, ShellFailure>
}

/// Serves the computer frames (D3) for the shell that may be the computer host. Called on the
/// main actor. The client tracks every request until its terminal reply. Actions converge even
/// after disconnection: the undelivered reply is reconciled through `computer.hello` and `status`.
/// Screen sharing instead belongs to its connection and is cancelled when that connection ends.
public protocol ComputerRequestHandling: AnyObject {
  /// The host as this connection's `computer.hello` announces it, current when it opens.
  func computerHello() -> ComputerHelloWire
  /// Serves one request to its terminal reply; never throws, a failure is a failed reply.
  func serve(_ request: HostRequestWire) async -> HostReplyWire
  /// `computer.cancel`: stop admitting the run's (or operation's) work and converge what runs.
  func cancel(_ cancel: ComputerCancelWire)
  /// The reply to `request` left on the connection the request came on (`delivered`), or could
  /// not, because that connection closed first.
  func replyFinished(_ request: HostRequestWire, delivered: Bool)
}

/// The shell's own stream connection (decisions Q4-4', Q5-A1/A2): the only connection Swift
/// reconnects itself. On every open it subscribes with no tasks, status and task activity,
/// declares the shell modules it serves (`capability.declare`), and pings as a keepalive. It
/// decodes only the control frames (``ControlFrame``), hands the invalidations to
/// ``invalidations``, and drops everything else. A shell module call is
/// answered only on the connection it came on: the service bound it to that connection's
/// declaration, and a new connection declares afresh.
public final class ControlStreamClient {
  public enum ConnectionState: Equatable, Sendable {
    /// Trying to connect, and never connected since ``start()``: keep the last known status.
    case connecting
    case connected
    /// Connected before, dropped, retrying: show the service as unavailable.
    case reconnecting
    /// No service endpoint (Debug: `pnpm dev` is not running), or stopped.
    case disconnected
  }

  /// Root tasks running and needing attention, for the menu bar.
  public struct Status: Equatable, Sendable {
    public let running: Int
    public let attention: Int
  }

  public private(set) var state: ConnectionState = .disconnected {
    didSet { if state != oldValue { onConnectionState?(state) } }
  }
  public private(set) var status: Status?
  public var onConnectionState: (@MainActor (ConnectionState) -> Void)?
  public var onStatus: (@MainActor (Status) -> Void)?
  /// A complete authoritative board; each reconnect receives a fresh snapshot, even when empty.
  public var onTaskActivity: (@MainActor (TaskActivitySnapshotWire) -> Void)?
  /// The listeners of the `invalidate` scopes the shell acts on.
  public let invalidations = ControlInvalidations()
  /// Why the service is unavailable while ``state`` is ``ConnectionState/disconnected``.
  public private(set) var unavailable: ServiceUnavailable?

  /// The computer host, when this shell serves computer requests; set before ``start()``.
  public weak var computer: (any ComputerRequestHandling)?
  /// Presents what the service asks the app to show (`shell.present`); set before ``start()``.
  public weak var presenter: (any ShellPresenting)?

  private let link: ServiceLink
  private weak var modules: (any ShellModuleServing)?
  /// Shell module calls being served, by call id, with the connection each came on.
  private var shellCalls: [String: (task: Task<Void, Never>, connection: Int)] = [:]
  /// Computer requests being served, by request id, with the connection each came on.
  private var computerRequests:
    [String: (task: Task<Void, Never>, connection: Int?, screenSharing: Bool)] = [:]
  /// The open connection's number; nil while none is open.
  private var liveConnection: Int?
  private var connections = 0
  private var socket: ServiceWebSocket?
  private var loop: Task<Void, Never>?
  private var pinger: Task<Void, Never>?
  private var observation: ServiceLinkObservation?
  private var wake: CheckedContinuation<Void, Never>?
  private lazy var systemProxy = ServiceSystemProxyObserver { [weak self] snapshot in
    do {
      self?.socket?.send(try ServiceSystemProxy.frame(snapshot))
    } catch {
      RelayLog.control.error("Could not encode the system proxy update.")
    }
  }

  public init(link: ServiceLink, modules: any ShellModuleServing) {
    self.link = link
    self.modules = modules
  }

  public func start() {
    guard loop == nil else { return }
    state = .connecting
    observation = link.observeChanges { [weak self] current in
      guard let self, let socket, current.map({ !socket.endpoint.isSameInstance(as: $0) }) ?? true
      else { return }
      socket.close(code: WebSocketCloseCode.serviceRestart, reason: "The agent service restarted.")
      connectionEnded()
    }
    loop = Task { await run() }
  }

  public func stop() {
    loop?.cancel()
    loop = nil
    observation = nil
    socket?.close(code: 1000, reason: "The app is quitting.")
    connectionEnded()
    state = .disconnected
  }

  private func run() async {
    var failures = 0
    var everConnected = false
    while !Task.isCancelled {
      let resolved = await link.endpoint()
      guard !Task.isCancelled else { return }
      switch resolved {
      case .failure(let reason):
        unavailable = reason
        state = .disconnected
      case .success(let endpoint):
        unavailable = nil
        state = everConnected ? .reconnecting : .connecting
        if await connect(endpoint) {
          everConnected = true
          failures = 0
        }
        guard !Task.isCancelled else { return }
        state = everConnected ? .reconnecting : .connecting
      }
      try? await Task.sleep(for: ControlStream.reconnectDelay(failures: failures))
      failures += 1
    }
  }

  /// Runs one connection until it closes; true when it opened.
  private func connect(_ endpoint: ServiceEndpoint) async -> Bool {
    var opened = false
    let socket = ServiceWebSocket(
      endpoint: endpoint,
      events: .init(
        onOpen: { [weak self] in
          opened = true
          self?.opened()
        },
        onText: { [weak self] in self?.handle($0) },
        onBinary: {},
        onClose: { [weak self] code, reason in
          RelayLog.control.info("The control stream closed (\(code) \(reason)).")
          self?.connectionEnded()
        }))
    self.socket = socket
    await withCheckedContinuation { continuation in
      wake = continuation
      socket.start()
    }
    return opened
  }

  private func opened() {
    guard let socket else { return }
    socket.send(ControlStream.subscribe())
    if let modules { socket.send(ControlStream.declare(modules.declaredModules)) }
    connections += 1
    liveConnection = connections
    announceComputerHost()
    invalidations.connectionOpened()
    systemProxy.start()
    state = .connected
    pinger = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: ControlStream.pingInterval)
        guard !Task.isCancelled else { return }
        self?.socket?.send(ControlStream.ping())
      }
    }
  }

  private func connectionEnded() {
    liveConnection = nil
    // The service ended these calls with the connection; their panels and prompts close.
    for call in shellCalls.values { call.task.cancel() }
    shellCalls = [:]
    // Sharing is session-scoped read access. Unlike input actions it has nothing to converge
    // after disconnection, and a queued start must never present a picker on a later connection.
    for request in computerRequests.values where request.screenSharing { request.task.cancel() }
    systemProxy.stop()
    pinger?.cancel()
    pinger = nil
    socket = nil
    wake?.resume()
    wake = nil
  }

  private func handle(_ text: String) {
    switch ControlFrameDecoder.decode(text) {
    case .frame(let frame):
      handle(frame)
    case .ignored:
      break
    case .malformed(let type):
      RelayLog.control.error("Dropped a malformed \(type, privacy: .public) frame.")
    }
  }

  private func handle(_ frame: ControlFrame) {
    switch frame {
    case .status(let running, let attention):
      let status = Status(running: running, attention: attention)
      self.status = status
      onStatus?(status)
    case .taskActivity(let snapshot):
      onTaskActivity?(snapshot)
    case .capabilityCall(let call):
      serveShell(call)
    case .capabilityUnreadable(let id):
      let failure = ShellFailure(.badRequest, "This version of Atd cannot read the call.")
      socket?.send(ControlStream.reply(id: id, .failure(failure)))
    case .capabilityCancel(let id):
      shellCalls.removeValue(forKey: id)?.task.cancel()
    case .capabilityDeclared(let ack):
      RelayLog.control.info("Shell modules registered as \(ack.connectionId, privacy: .public).")
    case .widgetsInvalidated, .automationsInvalidated, .taskNoticesInvalidated,
      .pluginNoticesInvalidated, .addonsInvalidated, .extensionsInvalidated,
      .chromeSitesInvalidated, .settingsInvalidated:
      invalidations.notify(frame)
    case .computerRequest(let request):
      serveComputer(request)
    case .computerCancel(let cancel):
      computer?.cancel(cancel)
    case .shellPresent(let id, let request):
      guard let connection = liveConnection, let presenter else { break }
      Task { [weak self] in
        let frame = ShellPresentFrames.presented(id: id, await presenter.present(request))
        if self?.liveConnection == connection { self?.socket?.send(frame) }
      }
    case .shellPresentUnreadable(let id, let refusal):
      socket?.send(ShellPresentFrames.presented(id: id, refusal))
    case .pong:
      break
    case .error(let message):
      RelayLog.control.error("The control stream reported: \(message)")
    }
  }

  /// Serves a call in a tracked task bound to the connection it came on. A repeated call id
  /// joins the one already running; without a module host the call is refused at once.
  private func serveShell(_ call: ShellCall) {
    guard let connection = liveConnection, shellCalls[call.id] == nil else { return }
    guard let modules else {
      let failure = ShellFailure(.failed, "The desktop app cannot serve this call now.")
      socket?.send(ControlStream.reply(id: call.id, .failure(failure)))
      return
    }
    let task = Task { [weak self] in
      let result = await modules.serve(call)
      self?.finishShell(call.id, result, connection: connection)
    }
    shellCalls[call.id] = (task, connection)
  }

  /// Sends the answer on the call's own connection; a cancelled call, or one whose connection
  /// closed, is not answered.
  private func finishShell(
    _ id: String, _ result: Result<JSONValue, ShellFailure>, connection: Int
  ) {
    guard shellCalls[id]?.connection == connection else { return }
    shellCalls[id] = nil
    guard connection == liveConnection, let socket else { return }
    socket.send(ControlStream.reply(id: id, result))
  }

  /// Sends `computer.hello` on the open connection: after every subscribe, and again when the
  /// host's lock or published profiles change.
  public func announceComputerHost() {
    guard let socket, liveConnection != nil, let computer else { return }
    do {
      socket.send(try ComputerFrames.hello(computer.computerHello()))
    } catch {
      RelayLog.control.error("Could not encode the computer hello.")
    }
  }

  /// Sends one `computer.progress` on the open connection; progress is display state, so with
  /// none open it is dropped.
  public func sendComputerProgress(_ progress: ComputerProgressWire) {
    guard let socket, liveConnection != nil,
      let frame = try? ComputerFrames.progress(progress)
    else { return }
    socket.send(frame)
  }

  /// Computer requests not answered yet.
  public var computerRequestsInFlight: Int { computerRequests.count }

  /// Serves a request in a tracked task. A repeated request id joins the one already running,
  /// whose reply answers it; without a host the request is refused at once.
  private func serveComputer(_ request: HostRequestWire) {
    guard let computer else {
      sendComputerReply(
        .failed(request, .hostUnavailable, "This app does not serve computer requests."))
      return
    }
    guard computerRequests[request.requestId] == nil else { return }
    let connection = liveConnection
    let screenSharing = if case .screenShare = request.op { true } else { false }
    let task = Task { [weak self] in
      if screenSharing,
        Task.isCancelled || connection == nil || self?.liveConnection != connection
      {
        self?.finishComputer(
          request, reply: .failed(request, .hostUnavailable, "The sharing connection ended."),
          connection: connection)
        return
      }
      let reply = await computer.serve(request)
      self?.finishComputer(request, reply: reply, connection: connection)
    }
    computerRequests[request.requestId] = (task, connection, screenSharing)
  }

  private func finishComputer(_ request: HostRequestWire, reply: HostReplyWire, connection: Int?) {
    computerRequests[request.requestId] = nil
    let delivered = connection != nil && connection == liveConnection && sendComputerReply(reply)
    computer?.replyFinished(request, delivered: delivered)
  }

  @discardableResult
  private func sendComputerReply(_ reply: HostReplyWire) -> Bool {
    guard let socket else { return false }
    do {
      socket.send(try ComputerFrames.reply(reply))
      return true
    } catch {
      RelayLog.control.error("Could not encode a computer reply.")
      return false
    }
  }
}
