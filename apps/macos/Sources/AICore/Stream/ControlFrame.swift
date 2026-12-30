import Foundation

/// The only service frames the shell's control stream acts on. Task events, `summaries`,
/// `resumed`, `invalidate` of any scope but `widgets`, `automations`, `taskNotices`,
/// `pluginNotices`, `addons`, `extensions`, `chromeSites` and `settings`, and anything newer are
/// dropped: the shell holds the activity projection, not a task cache.
public enum ControlFrame: Equatable, Sendable {
  /// Menu bar counts: root tasks running (queued, running, stopping) and needing attention.
  case status(running: Int, attention: Int)
  /// The service's complete current/recent task activity, independent of task replay.
  case taskActivity(TaskActivitySnapshotWire)
  /// `capability.call`: one shell module call to serve and answer on this connection.
  case capabilityCall(ShellCall)
  /// A `capability.call` whose call this build cannot read; the shell refuses it by id so the
  /// caller is not left waiting for the op's time limit.
  case capabilityUnreadable(id: String)
  /// `capability.cancel`: the call ended without its answer; close its panel or prompt.
  case capabilityCancel(id: String)
  /// `capability.declared`: the ops the service registered for this connection.
  case capabilityDeclared(ShellDeclaredFrame)
  case pong
  /// A frame the service could not handle (for example a refused registration).
  case error(String)
  /// `invalidate` with scope `widgets` (`InvalidateFrameSchema`): the widget catalog, a snapshot
  /// or the launcher's app list changed, so the shell pulls `GET /v1/widgets/snapshots` again.
  case widgetsInvalidated
  /// `invalidate` with scope `automations`: an automation, its runs or the pending notices
  /// changed, so the shell pulls `GET /v1/automation-notices` for notifications to post.
  case automationsInvalidated
  /// `invalidate` with scope `taskNotices`: the service queued a task notice, so the shell pulls
  /// `GET /v1/task-notices` for notifications to post.
  case taskNoticesInvalidated
  /// `invalidate` with scope `pluginNotices`: the service queued a plugin notice, so the shell
  /// pulls `GET /v1/plugin-notices` for notifications to post.
  case pluginNoticesInvalidated
  /// `invalidate` with scope `addons`: an add-on's install state changed, so the shell pulls
  /// `GET /v1/addons` for the engine paths it runs.
  case addonsInvalidated
  /// `invalidate` with scope `extensions`: a plugin or its runtime changed, so the shell pulls
  /// `GET /v1/plugin-runtimes` for the status menu's background section.
  case extensionsInvalidated
  /// The saved access backing Chrome's per-profile site switches changed.
  case chromeSitesInvalidated
  /// `invalidate` with scope `settings`: user settings changed, so telemetry status is re-checked.
  case settingsInvalidated
  /// `computer.request`: one request to this shell as the bound computer host.
  case computerRequest(HostRequestWire)
  /// `computer.cancel`: stop a run's computer work, or one operation's.
  case computerCancel(ComputerCancelWire)
  /// `shell.present`: interface to present for work that started outside the app, answered once
  /// on this connection with `shell.presented` (``ShellPresentFrames``).
  case shellPresent(id: String, request: ShellPresentRequest)
  /// A `shell.present` of a known kind whose request this build cannot read; the shell answers it
  /// with `refusal` at once.
  case shellPresentUnreadable(id: String, refusal: ShellPresentAnswer)
}

public enum ControlFrameDecoding: Equatable, Sendable {
  case frame(ControlFrame)
  /// Not one of the decoded types (or an `invalidate` of another scope); carries the type when
  /// there is one, for logging.
  case ignored(type: String?)
  /// One of the decoded types in a shape the contract does not allow.
  case malformed(type: String)
}

public enum ControlFrameDecoder {
  public static func decode(_ text: String) -> ControlFrameDecoding {
    let data = Data(text.utf8)
    let decoder = JSONDecoder()
    guard let envelope = try? decoder.decode(Envelope.self, from: data) else {
      return .ignored(type: nil)
    }
    let frame: ControlFrame?
    switch envelope.type {
    case "status":
      frame = (try? decoder.decode(Status.self, from: data)).flatMap { status in
        status.running >= 0 && status.attention >= 0
          ? .status(running: status.running, attention: status.attention) : nil
      }
    case "task.activity":
      frame = (try? decoder.decode(TaskActivity.self, from: data)).map {
        .taskActivity($0.snapshot)
      }
    case "capability.call":
      if let call = try? decoder.decode(ShellCallFrame.self, from: data) {
        frame = .capabilityCall(call.call)
      } else {
        frame = (try? decoder.decode(CallId.self, from: data)).map {
          .capabilityUnreadable(id: $0.call.id)
        }
      }
    case "capability.cancel":
      frame = (try? decoder.decode(ShellCancelFrame.self, from: data)).map {
        .capabilityCancel(id: $0.id)
      }
    case "capability.declared":
      frame = (try? decoder.decode(ShellDeclaredFrame.self, from: data)).map {
        .capabilityDeclared($0)
      }
    case "computer.request":
      frame = (try? decoder.decode(ComputerServiceFrames.Request.self, from: data)).map {
        .computerRequest($0.request)
      }
    case "computer.cancel":
      frame = (try? decoder.decode(ComputerServiceFrames.Cancel.self, from: data)).map {
        .computerCancel($0.cancel)
      }
    case "shell.present":
      frame = ShellPresentFrames.decode(data)
    case "pong":
      frame = .pong
    case "error":
      frame = (try? decoder.decode(Failure.self, from: data)).map { .error($0.error) }
    case "invalidate":
      switch (try? decoder.decode(Invalidate.self, from: data))?.scope {
      case "widgets": frame = .widgetsInvalidated
      case "automations": frame = .automationsInvalidated
      case "taskNotices": frame = .taskNoticesInvalidated
      case "pluginNotices": frame = .pluginNoticesInvalidated
      case "addons": frame = .addonsInvalidated
      case "extensions": frame = .extensionsInvalidated
      case "chromeSites": frame = .chromeSitesInvalidated
      case "settings": frame = .settingsInvalidated
      // Other scopes concern the renderer's data, which the shell does not hold.
      default: return .ignored(type: envelope.type)
      }
    default:
      return .ignored(type: envelope.type)
    }
    return frame.map(ControlFrameDecoding.frame) ?? .malformed(type: envelope.type)
  }

  private struct Envelope: Decodable { let type: String }
  private struct TaskActivity: Decodable { let snapshot: TaskActivitySnapshotWire }
  private struct Status: Decodable {
    let running: Int
    let attention: Int
  }
  private struct CallId: Decodable {
    struct Call: Decodable { let id: String }
    let call: Call
  }
  private struct Failure: Decodable { let error: String }
  private struct Invalidate: Decodable { let scope: String }
}
