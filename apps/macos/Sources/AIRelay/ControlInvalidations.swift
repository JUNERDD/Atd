import AICore

/// Who pulls again for each `invalidate` scope the shell acts on (``ControlFrame``), and for a
/// connection that opened: a new or restarted service may hold different add-ons and runtimes
/// than the last one announced. Each listener pulls its own data; set them before
/// ``ControlStreamClient/start()``.
public final class ControlInvalidations {
  /// The service's widget catalog or snapshots changed (`widgets`).
  public var onWidgets: (@MainActor () -> Void)?
  /// An automation, its runs or the pending notices changed (`automations`).
  public var onAutomations: (@MainActor () -> Void)?
  /// The service queued a task notice (`taskNotices`).
  public var onTaskNotices: (@MainActor () -> Void)?
  /// The service queued a plugin notice (`pluginNotices`).
  public var onPluginNotices: (@MainActor () -> Void)?
  /// The installed add-ons may have changed: a connection opened or `addons`.
  public var onAddons: (@MainActor () -> Void)?
  /// The plugins or their runtimes may have changed: a connection opened or `extensions`.
  public var onExtensions: (@MainActor () -> Void)?
  /// Saved access for a Chrome site may have changed.
  public var onChromeSites: (@MainActor () -> Void)?
  /// User settings changed (`settings`), including opt-in telemetry preferences.
  public var onSettings: (@MainActor () -> Void)?

  init() {}

  /// Calls the listener of an invalidation frame. Any other frame acts on the stream itself,
  /// which ``ControlStreamClient`` serves.
  func notify(_ frame: ControlFrame) {
    switch frame {
    case .widgetsInvalidated: onWidgets?()
    case .automationsInvalidated: onAutomations?()
    case .taskNoticesInvalidated: onTaskNotices?()
    case .pluginNoticesInvalidated: onPluginNotices?()
    case .addonsInvalidated: onAddons?()
    case .extensionsInvalidated: onExtensions?()
    case .chromeSitesInvalidated: onChromeSites?()
    case .settingsInvalidated: onSettings?()
    case .status, .taskActivity, .capabilityCall, .capabilityUnreadable, .capabilityCancel,
      .capabilityDeclared, .pong, .error, .computerRequest, .computerCancel, .shellPresent,
      .shellPresentUnreadable:
      break
    }
  }

  /// A connection opened: what a new or restarted service may hold differently is read again.
  func connectionOpened() {
    onAddons?()
    onExtensions?()
  }
}
