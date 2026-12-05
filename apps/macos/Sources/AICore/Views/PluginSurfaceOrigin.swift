import Foundation

/// The documents of plugins' embedded surfaces (tool renderers, settings pages, panel overlays and
/// the home screen's empty state), mirrored from `packages/agent-contracts/src/plugin-surfaces.ts`
/// (`PLUGIN_SURFACE_HOST`, `pluginSurfaceDocumentUrl`; decision C36):
/// `ai-view://plugin/<runtimeId>/<revision>/<surface>`. They live on the view origin
/// (``ViewOrigin``) and get everything it enforces: the view scheme handler serves them from the
/// service under the view document's policy and headers byte for byte, so they are sandboxed and
/// have no network, and the bridge never trusts them. The query (`theme`, `lang`) only seeds the
/// first paint and, with the fragment, belongs to the page.
///
/// A plugin document's segments are matched raw: every valid one is plain ASCII that needs no
/// escaping, so any `%` in the path is refused and nothing is decoded. The renderer's navigation
/// lock admits one into a subframe only when the page's main frame started the navigation
/// (``RendererOrigin/allowsNavigation(to:target:)``), so a plugin's frame cannot move itself to
/// another plugin's document and pass for the frame the page made.
public enum PluginSurfaceOrigin {
  /// `PLUGIN_SURFACE_HOST`.
  public static let host = "plugin"
  /// The length range of a revision (`PLUGIN_REVISION_PATTERN`: `^[0-9a-f]{16,64}$`).
  static let revisionLength = 16...64
  /// The longest surface name (plugin-kit's `ITEM_NAME_PATTERN`).
  static let maxSurfaceNameLength = 128

  /// The plugin document a URL names, or nil unless it is exactly `ai-view://plugin` (no user,
  /// password or port; the scheme in any case, the host in lowercase) with three path segments
  /// that pass ``document(pluginId:revision:surface:)`` as they stand.
  public static func document(of url: URL?) -> PluginSurfaceDocument? {
    guard let url, url.scheme?.lowercased() == ViewOrigin.scheme,
      url.host(percentEncoded: true) == host, url.port == nil, url.user == nil,
      url.password == nil
    else { return nil }
    let path = url.path(percentEncoded: true)
    guard !path.contains("%") else { return nil }
    let segments = path.split(separator: "/", omittingEmptySubsequences: false)
    guard segments.count == 4, segments[0].isEmpty else { return nil }
    return document(
      pluginId: String(segments[1]), revision: String(segments[2]), surface: String(segments[3]))
  }

  /// The document of the plugin `pluginId`'s surface `surface` in its revision `revision`, or nil
  /// unless the id is a runtime id (``RuntimeId``), the revision 16–64 lowercase hex digits and
  /// the surface an item name (``isSurfaceName(_:)``).
  public static func document(pluginId: String, revision: String, surface: String)
    -> PluginSurfaceDocument?
  {
    guard RuntimeId.isValid(pluginId), isRevision(revision), isSurfaceName(surface) else {
      return nil
    }
    return PluginSurfaceDocument(pluginId: pluginId, revision: revision, surface: surface)
  }

  /// `PLUGIN_REVISION_PATTERN`: `^[0-9a-f]{16,64}$`, plugin-kit's store pattern.
  public static func isRevision(_ value: String) -> Bool {
    revisionLength.contains(value.utf8.count)
      && value.utf8.allSatisfy { byte in
        (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
          || (UInt8(ascii: "a")...UInt8(ascii: "f")).contains(byte)
      }
  }

  /// A surface's name, plugin-kit's `ITEM_NAME_PATTERN`: `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`.
  /// Such a name is a path segment that needs no escaping and never a dot segment.
  public static func isSurfaceName(_ value: String) -> Bool {
    let bytes = Array(value.utf8)
    guard (1...maxSurfaceNameLength).contains(bytes.count), isAlphanumeric(bytes[0]) else {
      return false
    }
    return bytes.allSatisfy {
      isAlphanumeric($0) || $0 == UInt8(ascii: "_") || $0 == UInt8(ascii: "-")
    }
  }

  private static func isAlphanumeric(_ byte: UInt8) -> Bool {
    (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte)
      || (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(byte)
      || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
  }
}

/// One plugin document: the surface `surface` of the plugin `pluginId` as its revision `revision`
/// froze it. Outside this module only ``PluginSurfaceOrigin`` makes one, after checking the ids.
public struct PluginSurfaceDocument: Hashable, Sendable {
  public let pluginId: String
  public let revision: String
  public let surface: String

  init(pluginId: String, revision: String, surface: String) {
    self.pluginId = pluginId
    self.revision = revision
    self.surface = surface
  }

  /// The service's shell-only route for the assembled document (`pluginSurfaceDocumentPath`,
  /// R1): `/v1/plugins/:id/revisions/:revision/surfaces/:surface/document`. Every segment is
  /// already in its plain form.
  public var servicePath: String {
    "/v1/plugins/\(pluginId)/revisions/\(revision)/surfaces/\(surface)/document"
  }
}
