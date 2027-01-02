import Foundation
import Testing

@testable import AICore

@Suite("Native localization")
struct ShellLocalizationTests {
  @Test("The pushed service language maps to a catalog language")
  func pushedLanguage() {
    #expect(ShellLanguage(appLanguage: "en") == .english)
    #expect(ShellLanguage(appLanguage: "zh-CN") == .simplifiedChinese)
    #expect(ShellLanguage(appLanguage: "fr") == nil)
  }

  @Test("Before the push, the first system language decides like the renderer")
  func systemLanguage() {
    #expect(ShellLanguage.system(preferredLanguages: ["zh-Hans-CN", "en"]) == .simplifiedChinese)
    #expect(ShellLanguage.system(preferredLanguages: ["zh-Hant-TW"]) == .simplifiedChinese)
    #expect(ShellLanguage.system(preferredLanguages: ["en-GB", "zh-Hans"]) == .english)
    #expect(ShellLanguage.system(preferredLanguages: []) == .english)
  }

  struct Catalog: Decodable {
    struct Entry: Decodable {
      let localizations: [String: Localization]
    }
    struct Localization: Decodable {
      struct Unit: Decodable {
        let state: String
        let value: String
      }
      let stringUnit: Unit
    }
    let sourceLanguage: String
    let strings: [String: Entry]
  }

  /// The catalog is compiled into the App target, so the test reads its source.
  static func catalog() throws -> Catalog {
    let url = URL(filePath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appending(path: "App/Localizable.xcstrings")
    return try JSONDecoder().decode(Catalog.self, from: Data(contentsOf: url))
  }

  @Test("Every key is in the catalog, translated into both languages")
  func catalogComplete() throws {
    let catalog = try Self.catalog()
    #expect(catalog.sourceLanguage == "en")
    let keys =
      ShellStringKey.allCases.map(\.rawValue)
      + ClipboardStringKey.allCases.map(\.rawValue)
      + ComputerMonitorStringKey.allCases.map(\.rawValue)
      + CaptureHintStringKey.allCases.map(\.rawValue)
      + CaptureBarStringKey.allCases.map(\.rawValue)
      + CaptureCommandsStringKey.allCases.map(\.rawValue)
      + TaskActivityStringKey.allCases.map(\.rawValue)
      + RecordingOptionsStringKey.allCases.map(\.rawValue)
      + RecordingIslandStringKey.allCases.map(\.rawValue)
      + RecordingEngineStringKey.allCases.map(\.rawValue)
      + RecordingOrchestrationStringKey.allCases.map(\.rawValue)
      + LongScreenshotCaptureStringKey.allCases.map(\.rawValue)
      + LongScreenshotChromeStringKey.allCases.map(\.rawValue)
      + LongScreenshotResultStringKey.allCases.map(\.rawValue)
      + LongScreenshotCardStringKey.allCases.map(\.rawValue)
      + CaptureTextStringKey.allCases.map(\.rawValue)
      + CaptureTextModeStringKey.allCases.map(\.rawValue)
      + LongScreenshotTextStringKey.allCases.map(\.rawValue)
      + ScreenshotSaveStringKey.allCases.map(\.rawValue)
      + CaptureToolsStringKey.allCases.map(\.rawValue)
      + DiagnosticsStringKey.allCases.map(\.rawValue)
      + AttachFailureStringKey.allCases.map(\.rawValue)
      + ChromeChannelStringKey.allCases.map(\.rawValue)
      + PluginNoticeStringKey.allCases.map(\.rawValue)
      + PluginRuntimeStringKey.allCases.map(\.rawValue)
      + PluginSurfaceStringKey.allCases.map(\.rawValue)
    #expect(Set(catalog.strings.keys) == Set(keys))
    for (key, entry) in catalog.strings {
      for language in ShellLanguage.allCases {
        let unit = entry.localizations[language.rawValue]?.stringUnit
        #expect(unit?.state == "translated", "\(key) in \(language.rawValue)")
        #expect(unit?.value.isEmpty == false, "\(key) in \(language.rawValue)")
      }
    }
  }

  @Test("Format specifiers agree between languages")
  func formatSpecifiers() throws {
    let catalog = try Self.catalog()
    for (key, entry) in catalog.strings {
      for specifier in ["%lld", "%@", "%1$@", "%2$@"] {
        let counts = ShellLanguage.allCases.map { language in
          entry.localizations[language.rawValue]?.stringUnit.value.components(
            separatedBy: specifier
          ).count
        }
        #expect(Set(counts).count == 1, "\(key) \(specifier)")
      }
    }
  }
}
