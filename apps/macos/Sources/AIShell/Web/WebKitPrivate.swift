import WebKit

/// Selector signatures for optional Objective-C dispatch. WebKit exposes these on WKPreferences
/// and its feature descriptors, without declaring conformance to a shared protocol.
@objc private protocol WebKitFeatureAccess {
  @objc(_features) static func webKitFeatures() -> [NSObject]?
  @objc(key) var webKitFeatureKey: String { get }
  @objc(_setEnabled:forFeature:) func setWebKitFeatureEnabled(
    _ enabled: Bool, for feature: NSObject)
}

/// Keep private WebKit settings capability-checked so missing selectors leave the defaults intact.
public enum WebKitPrivate {
  /// WebKit can coalesce pointer moves and paint hover feedback at 60 Hz even on faster displays.
  /// Let it follow the current display while retaining its own power and visibility throttling.
  static func preferDisplayRefreshRate(_ preferences: WKPreferences) {
    let preferencesClass: AnyClass = WKPreferences.self
    guard let features = preferencesClass.webKitFeatures?(),
      let preference = features.first(where: {
        ($0 as AnyObject).webKitFeatureKey == "PreferPageRenderingUpdatesNear60FPSEnabled"
      })
    else { return }
    (preferences as AnyObject).setWebKitFeatureEnabled?(false, for: preference)
  }

  /// Lets pages use `-apple-visual-effect: -apple-system-glass-material`, WebKit's in-page system
  /// glass (spike S5). Without it `CSS.supports` reports the property unsupported and
  /// `surface-glass` renders its translucent-fill fallback.
  @discardableResult
  public static func enableSystemAppearance(_ preferences: WKPreferences) -> Bool {
    set(true, forKey: "useSystemAppearance", setter: "_setUseSystemAppearance:", on: preferences)
  }

  /// Stops the web view painting its own background, so the window's material
  /// (``NativeMaterialView``) shows through a transparent page.
  @discardableResult
  public static func disableBackground(_ webView: WKWebView) -> Bool {
    set(false, forKey: "drawsBackground", setter: "_setDrawsBackground:", on: webView)
  }

  /// `setter` is the selector key-value coding resolves `key` to; WebKit implements these keys
  /// only as underscored setters (`_set<Key>:`), which KVC also searches.
  private static func set(
    _ value: Bool, forKey key: String, setter: String, on object: NSObject
  ) -> Bool {
    guard object.responds(to: NSSelectorFromString(setter)) else { return false }
    object.setValue(value, forKey: key)
    return true
  }
}
