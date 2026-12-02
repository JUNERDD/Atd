import Foundation

/// `GET /v1/plugins/:id/surfaces/:surface/host` (R5, `PluginSurfaceHost` in agent-contracts
/// `plugin-surfaces.ts`; decision C36): what the shell needs to host a plugin's standalone
/// surface, a window or a nonactivating panel, on the plugin's own user-app origin
/// `ai-userapp://<runtimeId>`. The service answers it for `window` and `panel` surfaces only.
public struct PluginSurfaceHost: Decodable, Equatable, Sendable {
  /// How the surface shows (`STANDALONE_SURFACE_TYPES`).
  public enum Presentation: String, Decodable, Equatable, Sendable {
    /// A window of its own, as a user app's.
    case window
    /// A nonactivating floating panel: the app in front keeps the menu bar until a click.
    case panel
  }

  /// The size the manifest asks for, in points; the minimums are optional there.
  public struct Window: Decodable, Equatable, Sendable {
    public let width: Double
    public let height: Double
    public let minWidth: Double?
    public let minHeight: Double?
  }

  /// The plugin's id, which is its runtime's and its origin's host.
  public let runtimeId: String
  public let pluginName: String
  /// The plugin revision the files come from; a new one reloads an open surface.
  public let revision: String
  public let surface: String
  public let type: Presentation
  public let title: String
  /// Absolute path of the directory holding the document inside the revision: the only directory
  /// the scheme handler serves the surface's files from.
  public let webRoot: String
  /// The document's file name in ``webRoot``.
  public let entry: String
  /// The plugin's `WKWebsiteDataStore` identifier, one per plugin, shared by its surfaces.
  public let dataStoreId: String
  public let window: Window
  public let material: UserAppRuntime.Surface

  /// The resize floor when the answer names none, never above the size: the contract's
  /// `PLUGIN_SURFACE_WINDOW_DEFAULT` minimums (`plugin-surfaces.ts`).
  static let defaultMinimum = (width: 420.0, height: 412.0)
  /// The longest entry file name, in bytes.
  static let maxEntryBytes = 255

  public enum Invalid: Error, Equatable, Sendable {
    case wrongSurface
    case revision
    case webRoot
    case entry
    case dataStore
    case window
  }

  /// Decodes and checks a host answer for the surface `surface` of the plugin `pluginId`. The
  /// service is trusted, but a mismatched identity, a relative root or an entry that is not one
  /// file name would make the handler serve the wrong files, so those fail here.
  public static func decode(_ data: Data, pluginId: String, surface: String) throws
    -> PluginSurfaceHost
  {
    let host = try JSONDecoder().decode(PluginSurfaceHost.self, from: data)
    try host.validate(pluginId: pluginId, surface: surface)
    return host
  }

  public func validate(pluginId: String, surface expected: String) throws(Invalid) {
    guard runtimeId == pluginId, RuntimeId.isValid(runtimeId), surface == expected else {
      throw .wrongSurface
    }
    guard PluginSurfaceOrigin.isRevision(revision) else { throw .revision }
    guard webRoot.hasPrefix("/") else { throw .webRoot }
    guard Self.isEntry(entry) else { throw .entry }
    guard dataStore != nil else { throw .dataStore }
    let sizes =
      [window.width, window.height] + [window.minWidth, window.minHeight].compactMap(\.self)
    guard sizes.allSatisfy({ $0.isFinite && $0 > 0 }) else { throw .window }
  }

  /// The parsed ``dataStoreId``.
  public var dataStore: UUID? { UUID(uuidString: dataStoreId) }

  public var webRootURL: URL { URL(filePath: webRoot, directoryHint: .isDirectory) }

  /// The window size with its minimums resolved as `pluginSurfaceWindow` does: the answer's,
  /// otherwise ``defaultMinimum``, never above the size.
  public var resolvedWindow: UserAppRuntime.Window {
    UserAppRuntime.Window(
      width: window.width, height: window.height,
      minWidth: min(window.minWidth ?? Self.defaultMinimum.width, window.width),
      minHeight: min(window.minHeight ?? Self.defaultMinimum.height, window.height))
  }

  /// One file name at the origin's root that is its own URL path segment: 1–255 ASCII letters,
  /// digits, `.`, `_` and `-`, no leading dot (the handler serves no hidden file), and not `api`,
  /// which the scheme handler routes to the backend (``UserAppRequestGate``).
  public static func isEntry(_ value: String) -> Bool {
    (1...maxEntryBytes).contains(value.utf8.count) && !value.hasPrefix(".")
      && value != UserAppRequestGate.apiSegment
      && value.utf8.allSatisfy { byte in
        (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte)
          || (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(byte)
          || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
          || byte == UInt8(ascii: ".") || byte == UInt8(ascii: "_") || byte == UInt8(ascii: "-")
      }
  }
}

/// Who a standalone surface's capability call comes from (R3), as the shell's registry knows it
/// from the window that asked, never from the page: the host's plugin, surface and revision, and
/// the host instance, one per open window.
public struct PluginSurfaceCaller: Equatable, Sendable {
  public let pluginId: String
  public let surface: String
  public let revision: String
  public let instance: String

  public init(host: PluginSurfaceHost, instance: String) {
    pluginId = host.runtimeId
    surface = host.surface
    revision = host.revision
    self.instance = instance
  }
}
