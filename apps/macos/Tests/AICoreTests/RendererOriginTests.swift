import Foundation
import Testing

@testable import AICore

@Suite("Renderer origin lockdown")
struct RendererOriginTests {
  /// A subframe navigation the page's main frame started, and one a subframe started.
  private static let subframes: [RendererOrigin.NavigationTarget] = [
    .subframe(fromMainFrame: true), .subframe(fromMainFrame: false),
  ]

  @Test("The main frame stays within ai-app://renderer; subframes load views; no new windows")
  func navigation() {
    let page = RendererOrigin.pageURL(fragment: "settings")
    #expect(page.absoluteString == "ai-app://renderer/#settings")
    #expect(
      RendererOrigin.pageURL(fragment: "settings?commandId=a%2Bb").absoluteString
        == "ai-app://renderer/#settings?commandId=a%2Bb")
    #expect(RendererOrigin.allowsNavigation(to: page, target: .mainFrame))
    #expect(!RendererOrigin.allowsNavigation(to: page, target: .subframe(fromMainFrame: true)))
    #expect(!RendererOrigin.allowsNavigation(to: page, target: .newWindow))
    for url in [
      "https://example.com/", "ai-app://other/", "ai-app://renderer:8080/",
      "ai-app://user@renderer/", "about:blank", "file:///etc/hosts", "ai-view://view/t1/c1",
      "ai-view://plugin/acme.notes/0123456789abcdef/card",
    ] {
      #expect(!RendererOrigin.allowsNavigation(to: URL(string: url), target: .mainFrame))
    }
    #expect(!RendererOrigin.allowsNavigation(to: nil, target: .mainFrame))
    let view = URL(string: "ai-view://view/t1/call_1?theme=dark&lang=en")
    for target in Self.subframes {
      #expect(RendererOrigin.allowsNavigation(to: view, target: target))
      #expect(!RendererOrigin.allowsNavigation(to: nil, target: target))
    }
    #expect(!RendererOrigin.allowsNavigation(to: view, target: .newWindow))
  }

  @Test("A subframe loads a plugin document only when the main frame started the navigation")
  func subframePluginDocuments() {
    for raw in [
      "ai-view://plugin/acme.notes/0123456789abcdef/card",
      "ai-view://plugin/acme.notes/0123456789abcdef/card?theme=dark&lang=zh-CN#x",
    ] {
      let url = URL(string: raw)
      #expect(RendererOrigin.allowsNavigation(to: url, target: .subframe(fromMainFrame: true)))
      #expect(!RendererOrigin.allowsNavigation(to: url, target: .subframe(fromMainFrame: false)))
      #expect(!RendererOrigin.allowsNavigation(to: url, target: .newWindow))
    }
  }

  @Test(
    "A subframe may load a well-formed view URL",
    arguments: [
      "ai-view://view/t1/c1", "ai-view://view/task_1-A/toolu_01AbC?theme=light&lang=zh-CN",
      "ai-view://view/t1/call_abc%7Cfc_1", "ai-view://view/t1/c1#section",
      "ai-view://view/t1/a%2Fb", "AI-VIEW://view/t1/c1", "ai-view://view/t1/%E4%B8%AD",
      "ai-view://view/t1/c1/widget", "ai-view://view/t1/c1/widget?theme=dark&lang=en",
      "ai-view://view/t1/widget", "ai-view://view/t1/widget/widget",
    ])
  func subframeViews(raw: String) {
    for target in Self.subframes {
      #expect(RendererOrigin.allowsNavigation(to: URL(string: raw), target: target))
    }
  }

  @Test(
    "A subframe loads nothing else: other origins, ports, credentials, other path shapes",
    arguments: [
      "https://example.com/", "ai-app://renderer/", "about:blank", "about:srcdoc",
      "data:text/html,x", "blob:ai-app://renderer/1", "ai-view://other/t1/c1",
      "ai-view://VIEW/t1/c1", "ai-view://view:8080/t1/c1", "ai-view://u@view/t1/c1",
      "ai-view://u:p@view/t1/c1", "ai-view://:@view/t1/c1", "ai-view:///t1/c1", "ai-view:/t1/c1",
      "ai-view://view", "ai-view://view/", "ai-view://view/t1", "ai-view://view/t1/",
      "ai-view://view/t1/c1/", "ai-view://view/t1/c1/x", "ai-view://view//c1",
      "ai-view://view/t1//", "ai-view-x://view/t1/c1",
      "ai-view://view/t1/c1/widget/", "ai-view://view/t1/c1/Widget", "ai-view://view/t1/c1/WIDGET",
      "ai-view://view/t1/c1/%77idget", "ai-view://view/t1/c1/widgets",
      "ai-view://view/t1/c1/widget/x", "ai-view://view/t1/c1//widget", "ai-view://view/t1//widget",
      "ai-view://view//c1/widget", "ai-view://plugin/acme.notes/0123456789abcdef",
      "ai-view://plugin/acme.notes/0123456789abcdef/card/", "ai-view://PLUGIN/a/0123456789abcdef/c",
      "ai-view://plugin/a/0123456789abcdef/%63", "ai-view://plugin:1/a/0123456789abcdef/c",
    ])
  func subframeRefused(raw: String) {
    for target in Self.subframes {
      #expect(!RendererOrigin.allowsNavigation(to: URL(string: raw), target: target))
    }
  }

  @Test("Messages are trusted only from the renderer's main frame")
  func senders() {
    #expect(
      RendererOrigin.isTrustedSender(
        scheme: "ai-app", host: "renderer", port: 0, isMainFrame: true))
    #expect(
      !RendererOrigin.isTrustedSender(
        scheme: "ai-app", host: "renderer", port: 0, isMainFrame: false))
    #expect(
      !RendererOrigin.isTrustedSender(scheme: "https", host: "renderer", port: 0, isMainFrame: true)
    )
    #expect(
      !RendererOrigin.isTrustedSender(
        scheme: "ai-app", host: "renderer", port: 1, isMainFrame: true))
  }

  @Test("link.open opens http and https only")
  func links() {
    #expect(ExternalLink.openable("https://example.com/a?b#c") != nil)
    #expect(ExternalLink.openable("HTTP://example.com") != nil)
    for link in ["file:///tmp", "javascript:alert(1)", "ai-app://renderer/", "mailto:a@b", "http:"]
    {
      #expect(ExternalLink.openable(link) == nil)
    }
  }
}

@Suite("View origin")
struct ViewOriginTests {
  @Test("Names the task and call once decoded, and re-encodes them for the service route")
  func document() throws {
    let url = URL(string: "ai-view://view/task_1-A/call_abc%7Cfc_1?theme=dark&lang=en#x")
    let view = try #require(ViewOrigin.document(of: url))
    #expect(view == ViewDocument(taskId: "task_1-A", callId: "call_abc|fc_1"))
    #expect(view.servicePath == "/v1/tasks/task_1-A/views/call_abc%7Cfc_1")
    let odd = try #require(ViewOrigin.document(of: URL(string: "ai-view://view/t/a%2Fb%20c%25")))
    #expect(odd.callId == "a/b c%")
    #expect(odd.servicePath == "/v1/tasks/t/views/a%2Fb%20c%25")
    let task = String(repeating: "a", count: 128)
    let call = String(repeating: "中", count: 256)
    let longest = URL(string: "ai-view://view/\(task)/\(RelayPath.encodeSegment(call))")
    #expect(ViewOrigin.document(of: longest) == ViewDocument(taskId: task, callId: call))
    let widget = try #require(
      ViewOrigin.document(of: URL(string: "ai-view://view/t1/a%2Fb/widget?theme=dark#x")))
    #expect(widget == ViewDocument(taskId: "t1", callId: "a/b", surface: .widget))
    #expect(widget.servicePath == "/v1/tasks/t1/views/a%2Fb/widget")
    #expect(
      ViewOrigin.document(taskId: "t1", callId: "c1", surface: .widget)
        == ViewDocument(taskId: "t1", callId: "c1", surface: .widget))
    #expect(ViewOrigin.document(taskId: "t 1", callId: "c1", surface: .window) == nil)
    #expect(ViewOrigin.document(taskId: "t1", callId: "..", surface: .window) == nil)
  }

  @Test(
    "Refuses foreign task ids, and call ids too long, with controls or dot segments",
    arguments: [
      "ai-view://view/t%201/c1", "ai-view://view/t.1/c1", "ai-view://view/t%2F1/c1",
      "ai-view://view/%E4%B8%AD/c1", "ai-view://view/\(String(repeating: "a", count: 129))/c1",
      "ai-view://view/t1/\(String(repeating: "c", count: 257))", "ai-view://view/t1/a%0Ab",
      "ai-view://view/t1/a%00", "ai-view://view/t1/a%7F", "ai-view://view/t1/a%C2%85",
      "ai-view://view/t1/.", "ai-view://view/t1/..", "ai-view://view/t1/%2e%2E",
      "ai-view://view/t1/%FF", "ai-view://view/%zz/c1",
      "ai-view://view/t%201/c1/widget", "ai-view://view/t1/../widget",
    ])
  func refused(raw: String) {
    #expect(ViewOrigin.document(of: URL(string: raw)) == nil)
  }
}

@Suite("Plugin surface origin")
struct PluginSurfaceOriginTests {
  private static let revision = "0123456789abcdef"

  @Test("Names the plugin, revision and surface as they stand, and their service route")
  func document() throws {
    let url = URL(string: "ai-view://plugin/acme.notes/\(Self.revision)/card?theme=dark&lang=en#x")
    let card = try #require(PluginSurfaceOrigin.document(of: url))
    #expect(
      card
        == PluginSurfaceDocument(pluginId: "acme.notes", revision: Self.revision, surface: "card"))
    #expect(
      card.servicePath == "/v1/plugins/acme.notes/revisions/\(Self.revision)/surfaces/card/document"
    )
    #expect(ViewOrigin.resolve(url) == .plugin(card))
    #expect(ViewOrigin.document(of: url) == nil)
    let longest = "a" + String(repeating: "b", count: 63)
    let hex = String(repeating: "f", count: 64)
    let name = "S" + String(repeating: "_-9", count: 42) + "x"
    let edge = URL(string: "AI-VIEW://plugin/\(longest)/\(hex)/\(name)")
    #expect(
      PluginSurfaceOrigin.document(of: edge)
        == PluginSurfaceDocument(pluginId: longest, revision: hex, surface: name))
    #expect(
      PluginSurfaceOrigin.document(of: URL(string: "ai-view://plugin/app-a1b2c3d4e5/\(hex)/x"))
        != nil)
    let view = URL(string: "ai-view://view/t1/c1")
    #expect(PluginSurfaceOrigin.document(of: view) == nil)
    #expect(ViewOrigin.resolve(view) == .view(ViewDocument(taskId: "t1", callId: "c1")))
    #expect(
      PluginSurfaceOrigin.document(pluginId: "a", revision: Self.revision, surface: "s") != nil)
    #expect(
      PluginSurfaceOrigin.document(pluginId: "A", revision: Self.revision, surface: "s") == nil)
  }

  /// The valid fixtures of contracts' `parsePluginSurfaceDocumentUrl`, which this parser matches:
  /// the query and fragment, escapes included, belong to the page.
  @Test(
    "Parses the contract's valid fixtures",
    arguments: [
      (
        "ai-view://plugin/com.example.notes/0123456789abcdef/main", "com.example.notes",
        "0123456789abcdef", "main"
      ),
      (
        "ai-view://plugin/com.example.notes/0123456789abcdef/main?theme=dark&lang=zh-CN",
        "com.example.notes", "0123456789abcdef", "main"
      ),
      (
        "ai-view://plugin/notes/" + String(repeating: "0123456789abcdef", count: 4)
          + "/tool-card_2#frag",
        "notes", String(repeating: "0123456789abcdef", count: 4), "tool-card_2"
      ),
      ("AI-VIEW://plugin/notes/0123456789abcdef/main", "notes", "0123456789abcdef", "main"),
      (
        "ai-view://plugin/notes/0123456789abcdef/main?lang=zh%2DCN#%41", "notes",
        "0123456789abcdef", "main"
      ),
      (
        "ai-view://plugin/\(String(repeating: "a", count: 64))/0123456789abcdef/"
          + String(repeating: "s", count: 128),
        String(repeating: "a", count: 64), "0123456789abcdef", String(repeating: "s", count: 128)
      ),
    ])
  func contractFixture(raw: String, pluginId: String, revision: String, surface: String) {
    let expected = PluginSurfaceDocument(pluginId: pluginId, revision: revision, surface: surface)
    #expect(PluginSurfaceOrigin.document(of: URL(string: raw)) == expected)
  }

  @Test(
    "Refuses other hosts, ports, credentials, path shapes, escapes and invalid segments",
    arguments: [
      "ai-view://PLUGIN/a/0123456789abcdef/s", "ai-view://plugin:1/a/0123456789abcdef/s",
      "ai-view://u@plugin/a/0123456789abcdef/s", "ai-view://u:p@plugin/a/0123456789abcdef/s",
      "ai-view://other/a/0123456789abcdef/s", "ai-app://plugin/a/0123456789abcdef/s",
      "ai-view-x://plugin/a/0123456789abcdef/s", "ai-view:///a/0123456789abcdef/s",
      "ai-view://plugin", "ai-view://plugin/", "ai-view://plugin/a/0123456789abcdef",
      "ai-view://plugin/a/0123456789abcdef/s/", "ai-view://plugin/a/0123456789abcdef/s/x",
      "ai-view://plugin//0123456789abcdef/s", "ai-view://plugin/a//s",
      "ai-view://plugin/a/0123456789abcdef/", "ai-view://plugin/a%2Eb/0123456789abcdef/s",
      "ai-view://plugin/a/0123456789abcdef/%73", "ai-view://plugin/a/0123456789abcdef/s%2Dx",
      "ai-view://plugin/a/0123456789abcde%66/s", "ai-view://plugin/../0123456789abcdef/s",
      "ai-view://plugin/a/0123456789abcdef/..", "ai-view://plugin/a/0123456789abcde/s",
      "ai-view://plugin/a/\(String(repeating: "a", count: 65))/s",
      "ai-view://plugin/a/0123456789ABCDEF/s", "ai-view://plugin/a/0123456789abcdeg/s",
      "ai-view://plugin/Acme/0123456789abcdef/s", "ai-view://plugin/-a/0123456789abcdef/s",
      "ai-view://plugin/a-/0123456789abcdef/s", "ai-view://plugin/a--b/0123456789abcdef/s",
      "ai-view://plugin/a..b/0123456789abcdef/s", "ai-view://plugin/a_b/0123456789abcdef/s",
      "ai-view://plugin/\(String(repeating: "a", count: 65))/0123456789abcdef/s",
      "ai-view://plugin/a/0123456789abcdef/_s", "ai-view://plugin/a/0123456789abcdef/s.x",
      "ai-view://plugin/a/0123456789abcdef/\(String(repeating: "s", count: 129))",
      "ai-view://plugin/a/0123456789abcdef/s;x", "ai-view://plugin/a/0123456789abcdef/s%20",
      "ai-view://view/notes/0123456789abcdef/main", "ai-view://plugin/notes./0123456789abcdef/main",
      "ai-view://plugin/notes/../0123456789abcdef/main", "ai-view://plugin/./0123456789abcdef/main",
      "ai-view://plugin/not%65s/0123456789abcdef/main",
      "ai-view://plugin/notes/0123456789abcdef/ma%69n",
      "ai-view://plugin/notes/\(String(repeating: "f", count: 65))/main",
      "ai-userapp://plugin/notes/0123456789abcdef/main",
      "https://plugin/notes/0123456789abcdef/main",
    ])
  func refused(raw: String) {
    #expect(PluginSurfaceOrigin.document(of: URL(string: raw)) == nil)
    #expect(ViewOrigin.resolve(URL(string: raw)) == nil)
  }
}
