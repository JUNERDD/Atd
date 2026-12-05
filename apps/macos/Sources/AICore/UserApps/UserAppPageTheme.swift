import Foundation

/// The theme and language the shell writes on the root element of every user-app page (decision
/// C36), at document start and again whenever the app's appearance, its language or the active
/// plugin theme changes: `lang` (the service's `en` / `zh-CN`) and `data-theme` (`light` /
/// `dark`) on every page; on a plugin surface's page also `color-scheme` and the plugin theme's
/// colors as `--<token>` properties of the inline style.
///
/// A legacy app's page keeps choosing its own scheme and colors (its build's `.dark` class and
/// tokens), which its glass window follows (``UserAppPageScripts/colorScheme``), so forcing them
/// there would change how existing apps look; it gets the two attributes, which change nothing it
/// already does. The scripts run in the isolated `.defaultClient` world, out of the page's reach.
public struct UserAppPageTheme: Equatable, Sendable {
  public var language: ShellLanguage
  public var dark: Bool
  /// The active plugin theme's colors; nil while the built-in theme applies.
  public var pluginTheme: PluginThemeColors?

  public init(language: ShellLanguage, dark: Bool, pluginTheme: PluginThemeColors?) {
    self.language = language
    self.dark = dark
    self.pluginTheme = pluginTheme
  }

  /// The page's `lang`: the service's language setting (`APP_LANGUAGES`).
  public var pageLanguage: String {
    switch language {
    case .english: "en"
    case .simplifiedChinese: "zh-CN"
    }
  }

  /// The values ``apply`` takes, for `callAsyncJavaScript`: `lang`, `theme`, `scheme` (empty to
  /// leave the page's own) and `tokens` (property names without `--` to colors).
  public func arguments(pluginSurface: Bool) -> [String: Any] {
    [
      "lang": pageLanguage, "theme": theme, "scheme": scheme(pluginSurface: pluginSurface),
      "tokens": tokens(pluginSurface: pluginSurface),
    ]
  }

  private var theme: String { dark ? "dark" : "light" }

  private func scheme(pluginSurface: Bool) -> String { pluginSurface ? theme : "" }

  private func tokens(pluginSurface: Bool) -> [String: String] {
    guard pluginSurface, let pluginTheme else { return [:] }
    return dark ? pluginTheme.dark : pluginTheme.light
  }

  /// The body of a function of `lang`, `theme`, `scheme` and `tokens` that writes them on the root
  /// element and returns whether it existed. The token names it set last live in the isolated
  /// world's own global, so a later call removes only those, never a property the page set.
  public static let apply = """
    const root = document.documentElement;
    if (!root) return false;
    root.lang = lang;
    root.dataset.theme = theme;
    if (scheme) root.style.setProperty('color-scheme', scheme);
    for (const name of globalThis.atdThemeTokens ?? []) {
      if (!(name in tokens)) root.style.removeProperty('--' + name);
    }
    for (const [name, value] of Object.entries(tokens)) {
      root.style.setProperty('--' + name, value);
    }
    globalThis.atdThemeTokens = Object.keys(tokens);
    return true;
    """

  /// The document-start script that writes the current values before the page's own scripts run
  /// or its styles apply, waiting for the root element when the document has none yet.
  public func script(pluginSurface: Bool) -> String {
    let state =
      [pageLanguage, theme, scheme(pluginSurface: pluginSurface)].map(Self.json)
      + [Self.json(tokens(pluginSurface: pluginSurface))]
    return """
      (() => {
        const apply = (lang, theme, scheme, tokens) => {
      \(Self.apply)
        };
        const state = [\(state.joined(separator: ", "))];
        if (apply(...state)) return;
        new MutationObserver((_, observer) => {
          if (apply(...state)) observer.disconnect();
        }).observe(document, { childList: true });
      })();
      """
  }

  private static func json(_ value: some Encodable) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    // Strings and string maps always encode.
    return String(decoding: try! encoder.encode(value), as: UTF8.self)
  }
}

/// The active plugin theme's colors (`pluginTheme.set`; contracts `plugin-theme.ts`): per
/// appearance, the tokens the theme sets, by name without `--`. A token it leaves out keeps the
/// page's own value.
public struct PluginThemeColors: Equatable, Sendable {
  public let light: [String: String]
  public let dark: [String: String]

  /// `PLUGIN_THEME_TOKENS`.
  public static let tokens: Set<String> = [
    "background", "foreground", "card", "popover", "primary", "primary-foreground", "secondary",
    "muted", "muted-foreground", "accent", "destructive", "border", "input", "ring", "chart-1",
    "chart-2", "chart-3", "chart-4", "chart-5",
  ]
  /// The hairlines, field wash and focus ring, which sit over others and may be translucent.
  static let translucentTokens: Set<String> = ["border", "input", "ring"]

  /// Nil unless every name is a theme token and every value its color: `#rrggbb`, or
  /// `#rrggbbaa` for ``translucentTokens``. The renderer pushes only a theme the service checked,
  /// so a failure here means the payload is not one; no part of it applies.
  public init?(light: [String: String], dark: [String: String]) {
    guard Self.isValid(light), Self.isValid(dark) else { return nil }
    self.light = light
    self.dark = dark
  }

  private static func isValid(_ tokens: [String: String]) -> Bool {
    tokens.allSatisfy { name, value in
      Self.tokens.contains(name)
        && isColor(value, translucent: translucentTokens.contains(name))
    }
  }

  static func isColor(_ value: String, translucent: Bool) -> Bool {
    let bytes = Array(value.utf8)
    guard bytes.first == UInt8(ascii: "#"), bytes.count == 7 || (translucent && bytes.count == 9)
    else { return false }
    return bytes.dropFirst().allSatisfy { byte in
      (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
        || (UInt8(ascii: "a")...UInt8(ascii: "f")).contains(byte)
        || (UInt8(ascii: "A")...UInt8(ascii: "F")).contains(byte)
    }
  }
}
