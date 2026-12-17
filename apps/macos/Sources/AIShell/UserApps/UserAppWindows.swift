import AICore
import AIRelay
import AppKit
import OSLog
import WebKit

/// The registry of user-app windows: at most one per legacy app, keyed by its id, and one per
/// standalone surface of a plugin, keyed by the plugin id and the surface (``UserAppSurfaceKey``,
/// decision C36). It is the authority the scheme handler and the `atdApp` bridge ask which origin
/// and surface a web view shows, so that identity always comes from the window that made a
/// request, never from the page.
///
/// Opening asks the service for the content every time (`GET /v1/apps/:appId/runtime` for an
/// app, R5 for a plugin surface): an open window comes to the front and reloads when its files
/// changed, and the data store id is remembered, since after a deletion only the shell still knows
/// it. Clearing an app's data and deleting it are the renderer's `userApp.clearData`, sent after
/// the service's own reset or deletion (``clearData(appId:forget:)``). Every page shows the
/// current theme and language (``UserAppThemeSource``).
final class UserAppWindows {
  private let services: ShellServices
  let storage: UserAppStorage
  private let modules: ShellModules
  private let themes = UserAppThemeSource()
  private var windows: [UserAppSurfaceKey: UserAppWindowController] = [:]
  /// Windows whose content is being fetched, so a double click opens one window.
  private var opening: Set<UserAppSurfaceKey> = []
  /// Closing a surface cancels its pending verified open even during the initial service fetch.
  private var verifying: Set<UserAppSurfaceKey> = []
  enum SurfaceOpenScope: Equatable {
    case task
    case call(sessionId: String)
  }
  private struct PendingSurfaceOpen {
    let scope: SurfaceOpenScope
    let operationId: String?
    let document: Int
    let task: Task<Void, any Error>
  }
  /// Only unconfirmed presentations belong to the requesting task or call; shown windows stay open.
  private var pendingSurfaceOpens: [UUID: PendingSurfaceOpen] = [:]
  private static let log = Logger(subsystem: "com.junerdd.ai", category: "user-apps")

  /// `userApp.state` for the renderer's pages: whether the app's window is open and the version
  /// it shows (nil while closed).
  var onState: ((_ appId: String, _ open: Bool, _ version: Int?) -> Void)?
  /// `pluginSurface.state` for the renderer's pages: whether the surface's window is open.
  var onSurfaceState: ((_ pluginId: String, _ surface: String, _ open: Bool) -> Void)?

  private(set) lazy var schemeHandler = UserAppSchemeHandler(link: services.link) {
    [weak self] webView in self?.host(for: webView)?.session
  }
  private(set) lazy var bridge = UserAppBridge(services: services, windows: self, modules: modules)

  init(services: ShellServices, storage: UserAppStorage, modules: ShellModules) {
    self.services = services
    self.storage = storage
    self.modules = modules
    themes.onChange = { [weak self] theme in
      guard let self else { return }
      for window in windows.values { window.host.setPageTheme(theme) }
    }
  }

  /// The host whose current web view is `webView`; nil for any other web view.
  func host(for webView: WKWebView?) -> UserAppHost? {
    guard let webView else { return nil }
    return windows.values.first { $0.host.webView === webView }?.host
  }

  /// The user-app window that is key, for the Edit menu.
  var keyHost: UserAppHost? { windows.values.first(where: \.isKey)?.host }

  /// `userApp.open`: focuses the app's window or opens one, reloading it when the version
  /// changed, or replacing it when the version asks for another window surface. A widget tap
  /// passes the route to show (already checked by ``WidgetLink``).
  func open(appId: String, route: String? = nil) async throws(BridgeError) {
    let failed = ShellStrings.shared.text(.userAppOpenFailed)
    guard UserAppOrigin.isValidAppId(appId) else { throw BridgeError(failed) }
    try await open(.app(appId), route: route) { client in
      .app(try await client.appRuntime(appId: appId))
    } failure: { error in
      Self.status(of: error) == 404 ? ShellStrings.shared.text(.userAppOpenMissing) : failed
    }
  }

  /// `pluginSurface.open`: focuses the surface's window or panel or opens one. The service
  /// refuses an unknown or embedded surface (404) and a plugin or surface that is off (409).
  func openPluginSurface(
    pluginId: String, surface: String, expectedRevision: String? = nil,
    canPresent: () -> Bool = { true },
    current: () -> Bool = { true }
  ) async throws(BridgeError) {
    let strings = ShellStrings.shared
    guard RuntimeId.isValid(pluginId), PluginSurfaceOrigin.isSurfaceName(surface) else {
      throw BridgeError(strings.text(PluginSurfaceStringKey.openMissing))
    }
    try await open(
      .pluginSurface(pluginId, surface), expectedRevision: expectedRevision,
      canPresent: canPresent, current: current
    ) { client in
      .pluginSurface(try await client.pluginSurfaceHost(pluginId: pluginId, surface: surface))
    } failure: { error in
      switch Self.status(of: error) {
      case 404: strings.text(PluginSurfaceStringKey.openMissing)
      case 409: strings.text(PluginSurfaceStringKey.openOff)
      default: strings.text(PluginSurfaceStringKey.openFailed)
      }
    }
  }

  /// Fetches the content of `key` and shows it; `failure` names what went wrong, from the
  /// service's error or, for a failure of the shell's own, nil.
  private func open(
    _ key: UserAppSurfaceKey, route: String? = nil, expectedRevision: String? = nil,
    canPresent: () -> Bool = { true },
    current: () -> Bool = { true },
    fetch: (ShellClient) async throws -> UserAppContent,
    failure: (_ error: (any Error)?) -> String
  ) async throws(BridgeError) {
    guard opening.insert(key).inserted else {
      if expectedRevision != nil { throw BridgeError(failure(nil)) }
      return
    }
    if expectedRevision != nil { verifying.insert(key) }
    defer {
      opening.remove(key)
      verifying.remove(key)
    }
    let content: UserAppContent
    let client: ShellClient
    do {
      client = try await services.client()
      content = try await fetch(client)
    } catch {
      let reason = String(describing: error)
      Self.log.error("A user-app window's content failed: \(reason, privacy: .public)")
      throw BridgeError(failure(error))
    }
    guard content.key == key, let dataStore = content.dataStore else {
      throw BridgeError(failure(nil))
    }
    let verified: PluginSurfaceHost?
    if let expectedRevision {
      guard case .pluginSurface(let host) = content, host.revision == expectedRevision,
        verifying.contains(key), current(), !Task.isCancelled
      else { throw BridgeError(failure(nil)) }
      verified = host
    } else {
      verified = nil
    }

    func present(_ window: UserAppWindowController) async throws(BridgeError) {
      guard let verified else { return window.show() }
      try await showVerified(
        window, expected: verified, endpoint: client.endpoint, canPresent: canPresent,
        current: current)
    }

    storage.rememberDataStore(dataStore, appId: content.runtimeId)
    if let window = windows[key], window.host.runtime.fitsWindow(of: content) {
      window.update(content)
      if let route { window.host.load(route: route) }
      try await present(window)
      return notify(key)
    }
    let rules: WKContentRuleList
    do {
      rules = try await storage.ruleList(appId: content.runtimeId)
    } catch {
      Self.log.error("A rule list failed: \(String(describing: error), privacy: .public)")
      throw BridgeError(failure(nil))
    }
    if verified != nil {
      guard verifying.contains(key), current(), !Task.isCancelled else {
        throw BridgeError(failure(nil))
      }
    }
    // Another open of the same window may have finished while this one waited.
    if let window = windows[key], window.host.runtime.fitsWindow(of: content) {
      if verified != nil { window.update(content) }
      try await present(window)
      return
    }
    if let window = windows[key] {
      // Content on another material or presentation: a live window cannot swap its material and
      // title bar or become a panel, so it closes, remembering its frame, and the new one opens
      // there. It stays open for the renderer throughout.
      window.onClose = nil
      window.close(steppingAside: false)
    }
    let host = UserAppHost(
      content: content, dataStore: dataStore, theme: themes.current, rules: rules,
      schemeHandler: schemeHandler, bridge: bridge)
    host.onExternalLink = { [weak self, weak host] url in
      guard let self, let host else { return }
      Task { await self.bridge.openClickedLink(url, from: host) }
    }
    let window = UserAppWindowController(host: host, storage: storage)
    window.onClose = { [weak self] key in
      self?.verifying.remove(key)
      self?.windows[key] = nil
      self?.notify(key)
    }
    if verified == nil { host.onFirstReady = { [weak window] in window?.show() } }
    windows[key] = window
    host.load(route: route)
    if verified != nil {
      do { try await present(window) } catch {
        if windows[key] === window { window.close(steppingAside: false) }
        throw error
      }
    }
    notify(key)
  }

  /// A plugin update, a reloaded page or a close during either await invalidates the
  /// receipt. Re-read the active service revision before ordering a new window in.
  private func showVerified(
    _ window: UserAppWindowController, expected: PluginSurfaceHost, endpoint: ServiceEndpoint,
    canPresent: () -> Bool, current: () -> Bool
  ) async throws(BridgeError) {
    let failed = BridgeError(ShellStrings.shared.text(PluginSurfaceStringKey.openFailed))
    let host = window.host
    let key = host.key
    guard let load = host.surfaceLoad, await load.wait() else { throw failed }
    func stillCurrent() -> Bool {
      current() && !Task.isCancelled && verifying.contains(key) && windows[key] === window
        && host.surfaceLoad === load && host.runtime == .pluginSurface(expected)
        && !host.webView.isLoading
    }
    guard stillCurrent() else { throw failed }
    do {
      let client = try await services.client()
      guard endpoint.isSameInstance(as: client.endpoint),
        try await client.pluginSurfaceHost(pluginId: expected.runtimeId, surface: expected.surface)
          == expected
      else { throw failed }
    } catch { throw failed }
    // Presenting a standalone window can itself transfer the key from the task panel.
    guard stillCurrent(), canPresent() else { throw failed }
    window.show()
    guard stillCurrent(), let native = host.webView.window, native === host.container.window,
      native.isVisible, !native.isMiniaturized
    else { throw failed }
  }

  /// `pluginSurface.close`, a page's `surface.close`: closes the window if open.
  func close(_ key: UserAppSurfaceKey) {
    verifying.remove(key)
    windows[key]?.close()
  }

  /// `userApp.close`: closes the app's window if open.
  func close(appId: String) { close(.app(appId)) }

  /// `pluginTheme.set`: every page takes the active plugin theme's colors (nil: built-in).
  func setPluginTheme(_ colors: PluginThemeColors?) {
    themes.setPluginTheme(colors)
  }

  /// `userApp.clearData`: closes the windows on the app's origin, which releases their web views,
  /// then clears its website data; with `forget` (a deleted app) removes the store, rule list and
  /// frame.
  func clearData(appId: String, forget: Bool) async throws(BridgeError) {
    guard UserAppOrigin.isValidAppId(appId) else {
      throw BridgeError(ShellStrings.shared.text(.userAppClearFailed))
    }
    for window in windows.values where window.host.runtimeId == appId { window.close() }
    guard await storage.clearData(appId: appId, forget: forget) else {
      throw BridgeError(ShellStrings.shared.text(.userAppClearFailed))
    }
  }

  private func notify(_ key: UserAppSurfaceKey) {
    let content = windows[key]?.host.runtime
    if let surface = key.surface {
      onSurfaceState?(key.runtimeId, surface, content != nil)
    } else if case .app(let runtime) = content {
      onState?(key.runtimeId, true, runtime.version)
    } else {
      onState?(key.runtimeId, false, nil)
    }
  }

  /// The service's status for a failed request; nil for anything else.
  private static func status(of error: (any Error)?) -> Int? {
    if case .http(let status, _, _) = error as? ShellClientError { return status }
    return nil
  }

  func hasPendingSurfaceOpen(operationId: String) -> Bool {
    pendingSurfaceOpens.values.contains { $0.operationId == operationId }
  }

  func registerSurfaceOpen(
    id: UUID, scope: SurfaceOpenScope, operationId: String?, document: Int,
    task: Task<Void, any Error>
  ) {
    pendingSurfaceOpens[id] = PendingSurfaceOpen(
      scope: scope, operationId: operationId, document: document, task: task)
  }

  func claimSurfaceOpen(_ id: UUID) -> Bool {
    pendingSurfaceOpens.removeValue(forKey: id) != nil
  }

  func removeSurfaceOpen(_ id: UUID) {
    pendingSurfaceOpens[id] = nil
  }

  func cancelSurfaceOpen(_ id: UUID) {
    pendingSurfaceOpens[id]?.task.cancel()
  }

  func cancelSurfaceOpens(_ scope: SurfaceOpenScope) {
    for opening in pendingSurfaceOpens.values where opening.scope == scope {
      opening.task.cancel()
    }
  }

  func cancelSurfaceOpening(operationId: String, document: Int) {
    pendingSurfaceOpens.values.first {
      $0.operationId == operationId && $0.document == document
    }?.task.cancel()
  }
}
