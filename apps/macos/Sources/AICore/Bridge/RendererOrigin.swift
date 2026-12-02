import Foundation

/// The one origin the shell trusts: `ai-app://renderer`, served by the relay's scheme handler.
/// Plan decision R6 replaces `frame-ancestors` (which WebKit ignores for custom schemes) with
/// navigation lockdown, and the bridge accepts only this origin's main frame. The page's only
/// subframes are the view origin's documents (``ViewOrigin``): generative views and plugins'
/// embedded surfaces, which are never trusted.
public enum RendererOrigin {
  public static let scheme = "ai-app"
  public static let host = "renderer"

  /// Where a navigation of the renderer's web view would load.
  public enum NavigationTarget: Sendable {
    case mainFrame
    /// A frame inside the page; `fromMainFrame` is whether the page's main frame started the
    /// navigation (`WKNavigationAction.sourceFrame`) rather than a subframe moving itself or
    /// another one.
    case subframe(fromMainFrame: Bool)
    /// No frame of the web view: `window.open` or a `target=_blank` link.
    case newWindow
  }

  /// The page each window loads; the settings and view windows add their fragment, which must
  /// already be percent-encoded (`settings?commandId=…`, `view?task=…&call=…`).
  public static func pageURL(fragment: String? = nil) -> URL {
    var components = URLComponents()
    components.scheme = scheme
    components.host = host
    components.path = "/"
    components.percentEncodedFragment = fragment
    return components.url!
  }

  /// The main frame stays on the renderer origin, and nothing opens in a new window. A subframe
  /// may load only a document of the view origin (``ViewOrigin/resolve(_:)``): a generative view's
  /// from any navigation, as before plugins; a plugin's embedded surface only when the main frame
  /// started the navigation (decision C36). The renderer names a plugin frame's identity by the
  /// frame element it made, so a frame that moved itself to another plugin's document must not
  /// load it.
  public static func allowsNavigation(to url: URL?, target: NavigationTarget) -> Bool {
    switch target {
    case .mainFrame: isRenderer(url)
    case .subframe(let fromMainFrame):
      switch ViewOrigin.resolve(url) {
      case .view?: true
      case .plugin?: fromMainFrame
      case nil: false
      }
    case .newWindow: false
    }
  }

  /// A script message is trusted only from the main frame of the renderer origin.
  /// `port` is `WKSecurityOrigin.port`, 0 when the origin has none.
  public static func isTrustedSender(
    scheme senderScheme: String, host senderHost: String, port: Int, isMainFrame: Bool
  ) -> Bool {
    isMainFrame && senderScheme == scheme && senderHost == host && port == 0
  }

  private static func isRenderer(_ url: URL?) -> Bool {
    guard let url, let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return false }
    return components.scheme?.lowercased() == scheme && components.host == host
      && components.port == nil && components.user == nil && components.password == nil
  }
}

/// Links the page may hand to the system browser (`link.open`): http and https only, checked
/// again in the shell whatever the page validated.
public enum ExternalLink {
  public static func openable(_ value: String) -> URL? {
    guard let components = URLComponents(string: value),
      let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https",
      let host = components.host, !host.isEmpty, let url = components.url
    else { return nil }
    return url
  }
}
