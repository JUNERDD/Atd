import Foundation

/// The frames the shell's control stream sends, and its timing. This is the one stream the
/// shell reconnects itself; the page's virtual sockets are never reconnected by Swift.
public enum ControlStream {
  /// Ping cadence: a keepalive, so an idle connection that silently died is noticed.
  public static let pingInterval: Duration = .seconds(60)

  /// Sent first on every connection. Before a subscribe the service sends the connection
  /// every task event; an empty `taskIds` receives none, and `status` asks for the menu bar
  /// counts. `taskActivity` opts into a full activity snapshot independently of task events.
  /// The shell tracks no epoch or seq, so it always subscribes from zero.
  public static func subscribe() -> String {
    fixed(
      Subscribe(
        type: "subscribe", epoch: 0, seq: 0, taskIds: [], status: true, taskActivity: true))
  }

  /// `capability.declare`: the shell modules and ops this connection serves, in a stable order.
  public static func declare(_ modules: [ShellModuleId: [ShellOpId]]) -> String {
    let declared = modules.sorted { $0.key.rawValue < $1.key.rawValue }.map { module, ops in
      ShellDeclareFrame.Module(module: module, ops: ops)
    }
    return fixed(ShellDeclareFrame(modules: declared))
  }

  /// `capability.reply` for call `id`: its answer, or why the shell could not serve it (the
  /// message cut to the contract's 2000 characters). An answer JSON cannot carry (a non-finite
  /// number) fails the call instead.
  public static func reply(id: String, _ result: Result<JSONValue, ShellFailure>) -> String {
    switch result {
    case .success(let value):
      if let frame = try? encode(Reply(type: "capability.reply", id: id, ok: true, value: value)) {
        return frame
      }
      return reply(
        id: id, .failure(ShellFailure(code: .failed, message: "The answer could not be encoded.")))
    case .failure(let failure):
      let error = ShellFailure(code: failure.code, message: String(failure.message.prefix(2000)))
      return fixed(Reply(type: "capability.reply", id: id, ok: false, error: error))
    }
  }

  public static func ping() -> String { fixed(Ping(type: "ping")) }

  /// Reconnect delay after `failures` consecutive failed connections: 250 ms doubling to
  /// 5 s, the same curve as the page's stream client.
  public static func reconnectDelay(failures: Int) -> Duration {
    .milliseconds(min(250 << min(max(failures, 0), 5), 5000))
  }

  private struct Subscribe: Encodable {
    let type: String
    let epoch: Int
    let seq: Int
    let taskIds: [String]
    let status: Bool
    let taskActivity: Bool
  }
  private struct Reply: Encodable {
    let type: String
    let id: String
    let ok: Bool
    var value: JSONValue?
    var error: ShellFailure?
  }
  private struct Ping: Encodable { let type: String }

  private static func encode(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
  }

  /// Frames made only of strings, integers and booleans, which always encode.
  private static func fixed(_ value: some Encodable) -> String {
    try! encode(value)
  }
}
