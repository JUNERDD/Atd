/// The one queue between the shell and one web view's page: every Swift → page message (call
/// results and errors, events, socket frames) leaves through it, so the page sees them in the
/// order Swift produced them.
///
/// Delivery follows spike S6: at most one `callAsyncJavaScript` in flight per web view, and the
/// first message queued while none is in flight is delivered on the next main-queue turn, so
/// what arrives in the same turn waits for one call. Each call carries one ``SwiftMessage``
/// (the contract's `deliver(message)`); consecutive socket frames are joined into one
/// `socket.frames` event of at most ``frameBatchBytes`` (its first frame always goes). S6
/// measured 8.1 ms p99 for a 2000-frame burst this way, against 141 ms when batching only per
/// run-loop turn.
///
/// What survives the page going away (a navigation or a WebContent crash):
/// - **States** (`window.active`, `window.visibility`): only the latest value per event, sent
///   once per change and again to every page that becomes ready. `userApp.state` is one state
///   per app and `pluginSurface.state` one per plugin surface (``NativeEvent/stateKey``), so
///   every app window's and surface's state is replayed.
/// - **App messages** (a command shortcut, imported attachments, an edit command): kept in order
///   until a ready page received them.
/// - **Document messages** (call results and errors, socket frames): dropped, since they belong
///   to the page that went away.
///
/// The outbox holds no timers or web views: its owner performs the ``Action`` it returns.
public struct BridgeOutbox: Sendable {
  public static var defaultFrameBatchBytes: Int { 4 * 1024 * 1024 }

  public enum Action: Equatable, Sendable {
    case none
    /// Call ``next()`` on the next main-queue turn and deliver what it returns.
    case flush
  }

  public enum Scope: Equatable, Sendable {
    /// Delivered to whichever page is ready next.
    case app
    /// Dropped when the current page goes away.
    case document
  }

  private enum Entry: Equatable, Sendable {
    case message(SwiftMessage, Scope)
    case frame(SocketFrame, bytes: Int)
  }

  private enum InFlight: Equatable, Sendable {
    case state(String)
    case entries([Entry])
  }

  public let frameBatchBytes: Int
  private var states: [String: NativeEvent] = [:]
  /// State names in first-set order, for a stable delivery order.
  private var stateOrder: [String] = []
  private var dirtyStates: Set<String> = []
  private var entries: [Entry] = []
  private var inFlight: InFlight?
  private var flushPending = false
  public private(set) var pageReady = false
  /// Incremented on each unload so stale async JS completions cannot disrupt a newer document.
  public private(set) var generation: UInt64 = 0

  public init(frameBatchBytes: Int = Self.defaultFrameBatchBytes) {
    self.frameBatchBytes = max(1, frameBatchBytes)
  }

  public var isInFlight: Bool { inFlight != nil }
  /// Messages and frames waiting, states excluded.
  public var pendingCount: Int { entries.count }
  /// The ``SocketFrame/byteCost`` of the frames waiting, the batch in flight excluded: what a page
  /// that stopped taking messages leaves queued in the shell (``FrameBacklog``).
  public private(set) var pendingFrameBytes = 0

  /// Records a state event; unchanged values are not sent again.
  public mutating func setState(_ event: NativeEvent) -> Action {
    let name = event.stateKey
    if states[name] == nil { stateOrder.append(name) }
    guard states[name] != event else { return .none }
    states[name] = event
    dirtyStates.insert(name)
    return schedule()
  }

  public mutating func post(_ message: SwiftMessage, scope: Scope) -> Action {
    entries.append(.message(message, scope))
    return schedule()
  }

  /// `bytes` approximates the frame's size on the bridge, for splitting batches.
  public mutating func post(frame: SocketFrame, bytes: Int) -> Action {
    let bytes = max(0, bytes)
    entries.append(.frame(frame, bytes: bytes))
    pendingFrameBytes += bytes
    return schedule()
  }

  /// The page installed its delivery function; every known state goes out again.
  public mutating func pageDidBecomeReady() -> Action {
    pageReady = true
    dirtyStates = Set(stateOrder)
    return schedule()
  }

  /// Drops queued socket frames (e.g. after streams fall behind) while preserving messages.
  public mutating func dropPendingFrames() {
    entries.removeAll { entry in
      if case .frame = entry { return true }
      return false
    }
    pendingFrameBytes = 0
  }

  /// The page went away. Clears any in-flight call immediately so a dropped WebKit callback on a
  /// closing or crashed view cannot wedge future documents, keeping `.app` messages and states.
  public mutating func pageDidUnload() {
    generation &+= 1
    pageReady = false
    flushPending = false
    if let settled = inFlight {
      inFlight = nil
      switch settled {
      case .state(let name):
        dirtyStates.insert(name)
      case .entries(let failed):
        let surviving = failed.filter {
          if case .message(_, .app) = $0 { return true }
          return false
        }
        if !surviving.isEmpty { entries.insert(contentsOf: surviving, at: 0) }
      }
    }
    entries.removeAll { entry in
      if case .message(_, .app) = entry { return false }
      return true
    }
    pendingFrameBytes = 0
  }

  /// The next message to deliver, or nil when none is due, no page is ready, or a call is in
  /// flight. A message marks a call in flight until ``completed(delivered:)``.
  public mutating func next() -> SwiftMessage? {
    flushPending = false
    guard pageReady, inFlight == nil else { return nil }
    if let name = stateOrder.first(where: dirtyStates.contains), let event = states[name] {
      dirtyStates.remove(name)
      inFlight = .state(name)
      return .event(event)
    }
    guard let first = entries.first else { return nil }
    if case .message(let message, _) = first {
      entries.removeFirst()
      inFlight = .entries([first])
      return message
    }
    var frames: [SocketFrame] = []
    var size = 0
    var taken = 0
    for entry in entries {
      guard case .frame(let frame, let bytes) = entry else { break }
      if !frames.isEmpty, size + bytes > frameBatchBytes { break }
      frames.append(frame)
      size += bytes
      taken += 1
    }
    inFlight = .entries(Array(entries.prefix(taken)))
    entries.removeFirst(taken)
    pendingFrameBytes -= size
    return .event(.socketFrames(SocketFramesEvent(frames: frames)))
  }

  /// The call in flight ended. Completions from an earlier document generation are ignored; a
  /// transient failure on a live document drops that batch without taking down `pageReady`.
  public mutating func completed(delivered _: Bool, generation callGeneration: UInt64? = nil)
    -> Action
  {
    if let callGeneration, callGeneration != generation { return .none }
    guard inFlight != nil else { return .none }
    inFlight = nil
    return schedule()
  }

  private mutating func schedule() -> Action {
    guard pageReady, inFlight == nil, !flushPending, !dirtyStates.isEmpty || !entries.isEmpty
    else { return .none }
    flushPending = true
    return .flush
  }
}

extension SocketFrame {
  /// Approximate size on the bridge, for ``BridgeOutbox`` batch splitting.
  public var byteCost: Int {
    switch self {
    case .open(let open): 48 + open.socketId.utf8.count
    case .message(let message): 48 + message.socketId.utf8.count + message.data.utf8.count
    case .close(let close): 48 + close.socketId.utf8.count + close.reason.utf8.count
    }
  }
}

extension NativeEvent {
  /// What a state event replaces: the previous value of the same event, or for `userApp.state`
  /// and `pluginSurface.state` the previous value for the same app or plugin surface.
  public var stateKey: String {
    if case .userAppState(let state) = self { return "\(name):\(state.appId)" }
    if case .pluginSurfaceState(let state) = self {
      return "\(name):\(state.pluginId)/\(state.surface)"
    }
    return name
  }
}

extension WindowVisibilityEvent {
  /// Convenience initializer when no open entry is associated (such as hidden visibility).
  public init(visible: Bool) {
    self.init(visible: visible, entry: nil)
  }
}
