import AICore
import AppKit
import Observation

/// The theme and language every user-app page shows now (``UserAppPageTheme``, decision C36), from
/// their one owner each: the app's appearance (``AppAppearance``, which `appearance.set` and the
/// system drive), the shell's language (``ShellStrings``, which `language.set` drives) and the
/// active plugin theme the panel renderer pushes (`pluginTheme.set`, ``setPluginTheme(_:)``).
/// ``onChange`` hears every move of any of them.
final class UserAppThemeSource {
  var onChange: ((UserAppPageTheme) -> Void)?
  private var pluginTheme: PluginThemeColors?
  private var languageObserver: (any NSObjectProtocol)?

  init() {
    languageObserver = NotificationCenter.default.addObserver(
      forName: ShellStrings.didChange, object: nil, queue: .main
    ) { [weak self] _ in MainActor.assumeIsolated { self?.changed() } }
    observeAppearance()
  }

  isolated deinit {
    if let languageObserver { NotificationCenter.default.removeObserver(languageObserver) }
  }

  var current: UserAppPageTheme {
    UserAppPageTheme(
      language: ShellStrings.shared.language, dark: AppAppearance.shared.isDark,
      pluginTheme: pluginTheme)
  }

  /// `pluginTheme.set`: the active plugin theme's colors, nil for the built-in theme.
  func setPluginTheme(_ colors: PluginThemeColors?) {
    guard colors != pluginTheme else { return }
    pluginTheme = colors
    changed()
  }

  /// Observation reports the change before it lands, so the new value is read on the next turn,
  /// where the observation is also renewed.
  private func observeAppearance() {
    withObservationTracking {
      _ = AppAppearance.shared.isDark
    } onChange: { [weak self] in
      Task { @MainActor [weak self] in
        guard let self else { return }
        observeAppearance()
        changed()
      }
    }
  }

  private func changed() { onChange?(current) }
}
