import AppKit

/// The browser's extensions page (`chrome://extensions`), where the person turns on Developer mode
/// and loads Atd for Chrome unpacked: the setup steps link to it (`computer.chrome.openExtensions`).
enum ChromeExtensionsPage {
  static let url = URL(string: "chrome://extensions")!

  /// The browsers the page falls back to when the default browser is not built on Chromium, the
  /// first installed one winning: Google Chrome's channels, then Chromium.
  static let fallbackBundleIds = [
    "com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.dev",
    "com.google.Chrome.canary", "org.chromium.Chromium",
  ]

  /// Opens the page in the person's default browser (the app that opens `https` links) when it is
  /// built on Chromium, since the browser they use is the one they load the extension into, and
  /// otherwise (Safari, Firefox, which have no such page) in ``fallbackBundleIds``; launches and
  /// activates it as needed. False when there is no such browser or it refused. The page goes as
  /// an open-URL event, which Chromium browsers take for `chrome://` pages, unlike URLs on their
  /// command line.
  static func open() async -> Bool {
    guard let browser = browser() else { return false }
    return await withCheckedContinuation { continuation in
      NSWorkspace.shared.open([url], withApplicationAt: browser, configuration: .init()) {
        _, error in continuation.resume(returning: error == nil)
      }
    }
  }

  private static func browser() -> URL? {
    let workspace = NSWorkspace.shared
    if let web = URL(string: "https:"), let preferred = workspace.urlForApplication(toOpen: web),
      isChromium(preferred)
    {
      return preferred
    }
    return fallbackBundleIds.lazy.compactMap(workspace.urlForApplication(withBundleIdentifier:))
      .first
  }

  /// Whether `app` is built on Chromium: one of its frameworks carries Chromium's renderer helper
  /// (`<name>.framework/Versions/<version>/Helpers/<app> Helper (Renderer).app`), as Chrome, Edge,
  /// Brave, Arc and their kin do. Safari and Firefox have none, and an Electron app keeps its
  /// helpers directly in `Frameworks`.
  static func isChromium(_ app: URL) -> Bool {
    let files = FileManager.default
    let frameworks = app.appending(path: "Contents/Frameworks", directoryHint: .isDirectory)
    let names = (try? files.contentsOfDirectory(atPath: frameworks.path)) ?? []
    return names.filter { $0.hasSuffix(".framework") }.contains { framework in
      let versions = frameworks.appending(
        path: "\(framework)/Versions", directoryHint: .isDirectory)
      return ((try? files.contentsOfDirectory(atPath: versions.path)) ?? []).contains { version in
        let helpers = versions.appending(path: "\(version)/Helpers", directoryHint: .isDirectory)
        let apps = (try? files.contentsOfDirectory(atPath: helpers.path)) ?? []
        return apps.contains { $0.hasSuffix(" Helper (Renderer).app") }
      }
    }
  }
}
