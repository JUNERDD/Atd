import AICore
import AIRelay
import AppKit
import WebKit

/// A user app's web view. Edit › Paste sends `pasteAttachingFiles:` (the renderer's paste,
/// ``ShellWebView``); here it is WebKit's plain paste, so ⌘V works in an app's fields. A glass
/// window moves from the drag regions its page reports (``WindowDraggingWebView``).
final class UserAppWebView: WindowDraggingWebView {
  @objc func pasteAttachingFiles(_ sender: Any?) {
    NSApp.sendAction(#selector(NSText.paste(_:)), to: self, from: sender)
  }
}

/// The state of a glass page's window that its styles key off (``UserAppPageScripts``).
struct UserAppWindowState: Equatable {
  var active: Bool
  var reduceTransparency: Bool
}

/// What the shell writes into a user-app page at document start: its theme and language on every
/// page (``UserAppPageTheme``), and a glass page's window state.
struct UserAppPageState: Equatable {
  var theme: UserAppPageTheme
  var window: UserAppWindowState
}

/// Builds a user-app host's web view and its document-start scripts; the configuration is made
/// here and nowhere else (``UserAppHost`` has the rules it follows).
enum UserAppWebConfiguration {
  /// What one web view is built from; the same for each rebuild after a crash.
  struct Parts {
    let dataStore: UUID
    let rules: WKContentRuleList
    let schemeHandler: UserAppSchemeHandler
    let bridge: UserAppBridge
    let colorScheme: UserAppColorSchemeHandler
  }

  static func makeWebView(_ parts: Parts, content: UserAppContent, state: UserAppPageState)
    -> UserAppWebView
  {
    let glass = content.material == .glass
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: parts.dataStore)
    configuration.setURLSchemeHandler(
      parts.schemeHandler, forURLScheme: UserAppSchemeHandler.scheme)
    let controller = configuration.userContentController
    controller.add(parts.rules)
    controller.addScriptMessageHandler(
      UserAppMessageHandler(bridge: parts.bridge), contentWorld: .page,
      name: UserAppBridge.messageHandler)
    addUserScripts(to: controller, content: content, state: state)
    if glass {
      // Only the shell's isolated world, where its script runs, has this handler.
      controller.add(
        parts.colorScheme, contentWorld: .defaultClient,
        name: UserAppPageScripts.colorSchemeHandler)
    }
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    // A glass page: in-page Liquid Glass for its overlays (set before the view exists), and a
    // transparent page over the window's glass, as the renderer's (spike S5, decision R5).
    if glass { WebKitPrivate.enableSystemAppearance(configuration.preferences) }
    let webView = UserAppWebView(frame: .zero, configuration: configuration)
    if glass {
      WebKitPrivate.disableBackground(webView)
      webView.underPageBackgroundColor = .clear
    }
    webView.allowsBackForwardNavigationGestures = false
    #if DEBUG
      webView.isInspectable = true
    #endif
    webView.autoresizingMask = [.width, .height]
    return webView
  }

  private static let errorCapture = UserAppErrorCapture.script(
    messageHandler: UserAppBridge.messageHandler)
  private static let dragRegions = UserAppPageScripts.dragRegions(
    messageHandler: UserAppBridge.messageHandler)

  /// The document-start scripts: the error capture and the theme on every page; on a glass page
  /// also the drag regions of its title bar strip, its window's state and the report of its
  /// color scheme. A state change replaces them all, since each load runs the scripts as they were
  /// when it started.
  static func addUserScripts(
    to controller: WKUserContentController, content: UserAppContent, state: UserAppPageState
  ) {
    let atStart = { (source: String, world: WKContentWorld) in
      controller.addUserScript(
        WKUserScript(
          source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
    }
    atStart(errorCapture, .page)
    atStart(state.theme.script(pluginSurface: content.isPluginSurface), .defaultClient)
    guard content.material == .glass else { return }
    atStart(dragRegions, .page)
    atStart(
      UserAppPageScripts.windowState(
        active: state.window.active, reduceTransparency: state.window.reduceTransparency),
      .defaultClient)
    atStart(UserAppPageScripts.colorScheme, .defaultClient)
  }
}
