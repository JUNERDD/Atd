import Foundation

/// Which window of the user-app origin `ai-userapp://<runtimeId>` a host is: a legacy app's one
/// window, keyed by the app's id alone, or one named standalone surface of a plugin (decision
/// C36). A plugin's surfaces share its origin and data store; the key keeps their windows, frames
/// and scheme sessions apart.
public struct UserAppSurfaceKey: Hashable, Sendable {
  /// The origin's host: the app's id or the plugin's.
  public let runtimeId: String
  /// The plugin surface's name; nil for a legacy app.
  public let surface: String?

  public static func app(_ appId: String) -> UserAppSurfaceKey {
    UserAppSurfaceKey(runtimeId: appId, surface: nil)
  }

  public static func pluginSurface(_ pluginId: String, _ surface: String) -> UserAppSurfaceKey {
    UserAppSurfaceKey(runtimeId: pluginId, surface: surface)
  }

  /// What per-window state (the frame) is stored under: an app's id as before, so legacy frames
  /// survive, or `<pluginId>/<surface>`, which no runtime id can equal.
  public var storageKey: String {
    guard let surface else { return runtimeId }
    return "\(runtimeId)/\(surface)"
  }
}

/// What one user-app host shows: a legacy app's current version (`GET /v1/apps/:appId/runtime`)
/// or a plugin's standalone surface (R5).
public enum UserAppContent: Equatable, Sendable {
  case app(UserAppRuntime)
  case pluginSurface(PluginSurfaceHost)

  public var key: UserAppSurfaceKey {
    switch self {
    case .app(let runtime): .app(runtime.appId)
    case .pluginSurface(let host): .pluginSurface(host.runtimeId, host.surface)
    }
  }

  public var runtimeId: String { key.runtimeId }

  /// The window's title: the app's name or the surface's title.
  public var name: String {
    switch self {
    case .app(let runtime): runtime.name
    case .pluginSurface(let host): host.title
    }
  }

  /// The `WKWebsiteDataStore` identifier: the app's, or the plugin's, shared by its surfaces.
  public var dataStore: UUID? {
    switch self {
    case .app(let runtime): runtime.dataStore
    case .pluginSurface(let host): host.dataStore
    }
  }

  /// The only directory the scheme handler serves the page's files from.
  public var webRootURL: URL {
    switch self {
    case .app(let runtime): runtime.webRootURL
    case .pluginSurface(let host): host.webRootURL
    }
  }

  public var window: UserAppRuntime.Window {
    switch self {
    case .app(let runtime): runtime.window
    case .pluginSurface(let host): host.resolvedWindow
    }
  }

  public var material: UserAppRuntime.Surface {
    switch self {
    case .app(let runtime): runtime.surface
    case .pluginSurface(let host): host.material
    }
  }

  /// A plugin's surface rather than a legacy app.
  public var isPluginSurface: Bool { key.surface != nil }

  /// A plugin's `panel` surface: a nonactivating floating panel rather than a window.
  public var isPanel: Bool {
    guard case .pluginSurface(let host) = self else { return false }
    return host.type == .panel
  }

  /// The page: an app's `index.html` with the route in the fragment, a surface's entry file.
  public func pageURL(route: String? = nil) -> URL {
    switch self {
    case .app(let runtime): UserAppOrigin.pageURL(appId: runtime.appId, route: route)
    case .pluginSurface(let host): UserAppOrigin.pageURL(appId: host.runtimeId, entry: host.entry)
    }
  }

  /// Whether `next` serves other files, so an open page reloads: another app version or plugin
  /// revision, web root or entry. A new name or title alone only retitles the window.
  public func reloads(for next: UserAppContent) -> Bool {
    switch (self, next) {
    case (.app(let current), .app(let next)):
      next.version != current.version || next.webRoot != current.webRoot
    case (.pluginSurface(let current), .pluginSurface(let next)):
      next.revision != current.revision || next.webRoot != current.webRoot
        || next.entry != current.entry
    default: true
    }
  }

  /// Whether a live window can show `next`: a window cannot swap its material and title bar or
  /// become a panel, so anything else opens a new one where the old one was.
  public func fitsWindow(of next: UserAppContent) -> Bool {
    material == next.material && isPanel == next.isPanel
  }
}
