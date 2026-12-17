import AICore
import AIRelay
import AppKit
import OSLog
import WebKit

/// Hosts one user-app page: a legacy app's current version or a plugin's standalone surface
/// (``UserAppContent``, decision C36). Its configuration is built by ``UserAppWebConfiguration``
/// and nowhere else, and holds none of the renderer's: no `ai-app` handler, no `aiNative` bridge,
/// no relay or virtual sockets. It has instead:
/// - the shared ``UserAppSchemeHandler`` for `ai-userapp`, which answers this web view as
///   ``key`` because the registry says so;
/// - the app's or plugin's own persistent `WKWebsiteDataStore(forIdentifier:)`, so its storage
///   survives relaunches and stays apart from every other origin and the renderer;
/// - the origin's content rule list (``UserAppContentPolicy``);
/// - the `atdApp` bridge (``UserAppMessageHandler``) and the document-start error capture;
/// - from the isolated `.defaultClient` world, the page's theme and language on its root element
///   (``UserAppPageTheme``), kept current by the registry.
///
/// A glass window's page (``UserAppRuntime/Surface/glass``) also gets what the renderer's pages
/// get on the same window material: the two private WebKit settings (``WebKitPrivate``), so the
/// page is transparent over the window's glass and its overlays render WebKit's in-page system
/// glass; from the `.defaultClient` world, the window state on its root element and the report of
/// its color scheme, which the window's glass takes (``UserAppGlass``); and the drag regions of
/// its title bar strip (``UserAppPageScripts``). An opaque window's page gets none of them.
///
/// Navigation is locked: the main frame stays on `ai-userapp://<runtimeId>/`, subframes never
/// load, new windows are never created, and a clicked web link goes to the browser only after the
/// user confirms (``onExternalLink``).
final class UserAppHost: NSObject {
  /// Which window of which origin this is.
  let key: UserAppSurfaceKey
  /// The window material, fixed for the host's life: content on another material opens in a new
  /// window (``UserAppWindows``).
  let material: UserAppRuntime.Surface
  /// The host instance a plugin surface's capability calls name (R3's `instance`).
  let instance = UUID().uuidString.lowercased()
  /// What the host shows now; a newer version or revision of the same key replaces it.
  private(set) var runtime: UserAppContent
  /// What the scheme handler serves for this web view.
  private(set) var session: UserAppSession
  private(set) var webView: UserAppWebView
  private(set) var surfaceLoad: SurfaceLoad?
  /// The view the window embeds; the web view fills it and is swapped inside it on a rebuild.
  let container = NSView()
  /// Asked to open a clicked http(s) link in the browser.
  var onExternalLink: ((URL) -> Void)?
  /// Runs once, when the first page can be shown: on its `app.ready`, a second after the main
  /// frame finished loading (a page that never posts it), or when loading failed.
  var onFirstReady: (() -> Void)?
  /// A glass page's color scheme whenever it reports another: true for dark.
  var onColorScheme: ((_ dark: Bool) -> Void)? {
    get { parts.colorScheme.onChange }
    set { parts.colorScheme.onChange = newValue }
  }

  private let parts: UserAppWebConfiguration.Parts
  private var crashes: [ContinuousClock.Instant] = []
  /// The page's theme and, on glass, its window's state; inactive until the window is key.
  private var state: UserAppPageState
  private var reduceTransparency: ReduceTransparencyObserver?
  private static let log = Logger(subsystem: "com.junerdd.ai", category: "user-apps")

  init(
    content: UserAppContent, dataStore: UUID, theme: UserAppPageTheme, rules: WKContentRuleList,
    schemeHandler: UserAppSchemeHandler, bridge: UserAppBridge
  ) {
    key = content.key
    material = content.material
    runtime = content
    session = UserAppSession(content)
    parts = UserAppWebConfiguration.Parts(
      dataStore: dataStore, rules: rules, schemeHandler: schemeHandler, bridge: bridge,
      colorScheme: UserAppColorSchemeHandler(appId: content.runtimeId))
    state = UserAppPageState(
      theme: theme,
      window: UserAppWindowState(
        active: false, reduceTransparency: ReduceTransparencyObserver.isReduced))
    webView = UserAppWebConfiguration.makeWebView(parts, content: content, state: state)
    super.init()
    install(webView)
    if material == .glass {
      reduceTransparency = ReduceTransparencyObserver { [weak self] reduce in
        guard let self else { return }
        setState { $0.window.reduceTransparency = reduce }
      }
    }
  }

  /// The origin's host: the app's id or the plugin's.
  var runtimeId: String { key.runtimeId }

  /// A plugin surface's identity for its capability calls; nil for a legacy app.
  var pluginCaller: PluginSurfaceCaller? {
    guard case .pluginSurface(let host) = runtime else { return nil }
    return PluginSurfaceCaller(host: host, instance: instance)
  }

  /// Loads the page, an app's at `route` when given (``UserAppContent/pageURL(route:)``).
  func load(route: String? = nil) {
    surfaceLoad?.invalidate()
    let navigation = webView.load(URLRequest(url: runtime.pageURL(route: route)))
    if runtime.isPluginSurface { surfaceLoad = navigation.map(SurfaceLoad.init) }
  }

  /// `app.ready` from the current page.
  func pageDidBecomeReady() { firstReady() }

  private func firstReady() {
    let ready = onFirstReady
    onFirstReady = nil
    ready?()
  }

  /// Newer content for the same key: serve its files and reload when they changed; otherwise
  /// only the name or title moves.
  func update(_ next: UserAppContent) {
    let reload = runtime.reloads(for: next)
    runtime = next
    guard reload else { return }
    session = UserAppSession(next)
    load()
  }

  /// The window became key or resigned it; only a glass page keys off it.
  func setWindowActive(_ active: Bool) {
    guard material == .glass else { return }
    setState { $0.window.active = active }
  }

  /// The app's appearance, its language or the plugin theme changed.
  func setPageTheme(_ theme: UserAppPageTheme) {
    setState { $0.theme = theme }
  }

  /// `window.dragRegions` from the current page.
  func setDragRegions(_ rects: [UserAppWindowDragRegionsPost.Rect]) {
    webView.dragRegions = rects.filter { $0.width > 0 && $0.height > 0 }.map {
      CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height)
    }
  }

  /// Gives the page its new state: the current page at once, and every later page at document
  /// start, since each load runs the scripts as they were when it started.
  private func setState(_ change: (inout UserAppPageState) -> Void) {
    var next = state
    change(&next)
    guard next != state else { return }
    let previous = state
    state = next
    let controller = webView.configuration.userContentController
    controller.removeAllUserScripts()
    UserAppWebConfiguration.addUserScripts(to: controller, content: runtime, state: next)
    if next.theme != previous.theme { pushTheme() }
    if next.window != previous.window { pushWindowState() }
  }

  /// Writes the theme and language into the current page.
  private func pushTheme() {
    webView.callAsyncJavaScript(
      UserAppPageTheme.apply,
      arguments: state.theme.arguments(pluginSurface: runtime.isPluginSurface),
      in: nil, in: .defaultClient)
  }

  /// Writes a glass page's window state into the current page.
  private func pushWindowState() {
    guard material == .glass else { return }
    webView.callAsyncJavaScript(
      UserAppPageScripts.applyWindowState,
      arguments: [
        "active": String(state.window.active),
        "reduce": String(state.window.reduceTransparency),
      ],
      in: nil, in: .defaultClient)
  }

  /// Takes the web view down for good: no message is heard and no request answered afterwards.
  /// The window releases the view; the data store can be removed once it is gone.
  func close() {
    reduceTransparency?.stop()
    reduceTransparency = nil
    tearDown()
  }

  private func tearDown() {
    surfaceLoad?.invalidate()
    surfaceLoad = nil
    webView.stopLoading()
    webView.navigationDelegate = nil
    webView.uiDelegate = nil
    let controller = webView.configuration.userContentController
    controller.removeAllScriptMessageHandlers()
    controller.removeAllUserScripts()
    controller.removeAllContentRuleLists()
    webView.removeFromSuperview()
  }

  private func install(_ webView: UserAppWebView) {
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.frame = container.bounds
    container.addSubview(webView)
  }

  /// Rebuilds the web view after its WebContent process died, keeping its drag regions until the
  /// new page reports its own. Three crashes within a minute stop the rebuilds so a page that
  /// crashes on load cannot spin.
  private func rebuild() {
    let now = ContinuousClock.now
    crashes = crashes.filter { now - $0 < .seconds(60) } + [now]
    guard crashes.count <= 3 else {
      return Self.log.fault("The app \(self.key.storageKey, privacy: .public) keeps crashing.")
    }
    let old = webView
    let wasFirstResponder = old.window?.firstResponder === old
    tearDown()
    let replacement = UserAppWebConfiguration.makeWebView(parts, content: runtime, state: state)
    replacement.dragRegions = old.dragRegions
    webView = replacement
    install(replacement)
    if wasFirstResponder { replacement.window?.makeFirstResponder(replacement) }
    load()
  }
}

extension UserAppHost: WKNavigationDelegate, WKUIDelegate {
  func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction
  ) async -> WKNavigationActionPolicy {
    let url = navigationAction.request.url
    let isMainFrame = navigationAction.targetFrame?.isMainFrame == true
    if UserAppOrigin.allowsNavigation(to: url, targetIsMainFrame: isMainFrame, appId: runtimeId) {
      return .allow
    }
    if isMainFrame { offerExternalLink(navigationAction) }
    return .cancel
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    guard webView === self.webView, runtime.isPluginSurface, let navigation,
      surfaceLoad?.navigation !== navigation
    else { return }
    surfaceLoad?.invalidate()
    surfaceLoad = SurfaceLoad(navigation)
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async
    -> WKNavigationResponsePolicy
  {
    if webView === self.webView { surfaceLoad?.observe(response, entry: runtime.pageURL()) }
    return .allow
  }

  /// A state change while this load was starting may have missed both its document-start script
  /// and the previous page, so the page gets the state again once committed.
  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    guard webView === self.webView else { return }
    pushTheme()
    pushWindowState()
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard webView === self.webView else { return }
    surfaceLoad?.finish(navigation, success: true)
    guard onFirstReady != nil else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      MainActor.assumeIsolated { self.firstReady() }
    }
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: any Error
  ) {
    if webView === self.webView {
      surfaceLoad?.finish(navigation, success: false)
      firstReady()
    }
  }

  func webView(
    _ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error
  ) {
    if webView === self.webView {
      surfaceLoad?.finish(navigation, success: false)
      firstReady()
    }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    guard webView === self.webView else { return }
    surfaceLoad?.invalidate()
    surfaceLoad = nil
    Self.log.error(
      "The app \(self.key.storageKey, privacy: .public) WebContent process terminated.")
    rebuild()
  }

  /// `window.open` and `target=_blank` never open a window; a clicked web link is offered to
  /// the browser like any other.
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    offerExternalLink(navigationAction)
    return nil
  }

  /// Only a link the user clicked, never a script's navigation, and only http and https.
  private func offerExternalLink(_ action: WKNavigationAction) {
    guard action.navigationType == .linkActivated,
      let url = action.request.url.flatMap({ ExternalLink.openable($0.absoluteString) })
    else { return }
    onExternalLink?(url)
  }
}
