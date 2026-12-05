import AICore
import Foundation
import WebKit

@testable import AIRelay

/// A windowless WKWebView on `ai-app://renderer/` served from a temporary bundle, relaying to a
/// ``StubService`` whose endpoint files live in a temporary data directory. Nothing touches the
/// user's data directories, and every port is assigned by the OS.
@MainActor
final class RelayHarness: NSObject, WKNavigationDelegate {
  static let pageScript = "window.loaded = true;"

  let stub: StubService
  let root: URL
  let dataDirectory: URL
  let link: ServiceLink
  let handler: RendererSchemeHandler
  /// Serves the page's `ai-view://` frames, as in the app's renderer web views.
  let views: ViewSchemeHandler
  let webView: WKWebView
  let pipe: VirtualSocketPipe
  /// What the pipe delivered, in order: the web view's outbox in the app.
  private let delivered: FrameLog
  var frames: [SocketFrame] { delivered.frames }
  private var loaded: CheckedContinuation<Void, Never>?

  /// - Parameter devServer: serve renderer files from the stub's dev-server mode instead of a
  ///   temporary bundle.
  init(stub: StubService, port: Int, devServer: Bool = false) throws {
    self.stub = stub
    root = FileManager.default.temporaryDirectory.appending(
      path: "relay-harness-\(UUID().uuidString)", directoryHint: .isDirectory)
    dataDirectory = root.appending(path: "data", directoryHint: .isDirectory)
    let bundle = root.appending(path: "renderer", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(
      at: dataDirectory.appending(path: "auth"), withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: bundle, withIntermediateDirectories: true)
    try Data(
      #"<!doctype html><html><head><script src="/app.js"></script></head><body>relay</body></html>"#
        .utf8
    ).write(to: bundle.appending(path: "index.html"))
    try Data(Self.pageScript.utf8).write(to: bundle.appending(path: "app.js"))

    link = ServiceLink(source: DevelopmentServiceSource(dataDirectory: dataDirectory))
    let renderer: RendererSource =
      devServer
      ? .devServer(DevServerOrigin(URL(string: "http://127.0.0.1:\(port)")!)!) : .bundle(bundle)
    handler = RendererSchemeHandler(renderer: renderer, link: link)
    views = ViewSchemeHandler(link: link)
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.setURLSchemeHandler(handler, forURLScheme: RendererSchemeHandler.scheme)
    configuration.setURLSchemeHandler(views, forURLScheme: ViewSchemeHandler.scheme)
    webView = WKWebView(
      frame: CGRect(x: 0, y: 0, width: 400, height: 300), configuration: configuration)
    let log = FrameLog()
    delivered = log
    pipe = VirtualSocketPipe(link: link) { log.frames.append($0) }
    super.init()
    try writeEndpoint(port: port, epoch: stub.epoch)
    webView.navigationDelegate = self
  }

  func writeEndpoint(port: Int, epoch: Int) throws {
    let endpoint: [String: Any] = [
      "version": 1, "serviceId": "stub-service", "protocolVersion": "1", "epoch": epoch,
      "host": "127.0.0.1", "port": port, "url": "http://127.0.0.1:\(port)",
      "pid": Int(getpid()), "startedAt": "2026-09-29T10:00:00.000Z",
    ]
    let token: [String: Any] = [
      "version": 1, "serviceId": "stub-service", "token": stub.token,
      "createdAt": "2026-09-29T10:00:00.000Z",
    ]
    try JSONSerialization.data(withJSONObject: endpoint).write(
      to: dataDirectory.appending(path: "endpoint.json"), options: .atomic)
    try JSONSerialization.data(withJSONObject: token).write(
      to: dataDirectory.appending(path: "auth/token"), options: .atomic)
  }

  func load() async {
    await withCheckedContinuation { continuation in
      loaded = continuation
      webView.load(URLRequest(url: URL(string: "ai-app://renderer/")!))
    }
  }

  /// Runs an async function body in the page and returns its result.
  func js(_ body: String) async throws -> Any? {
    try await webView.callAsyncJavaScript(body, contentWorld: .page)
  }

  /// Runs an async function body that returns an array.
  func values(_ body: String) async throws -> [Any] {
    try await js(body) as? [Any] ?? []
  }

  /// A harness on a fresh stub service, with its page loaded.
  static func started(devServer: Bool = false) async throws -> RelayHarness {
    let stub = try StubService()
    let port = try await stub.start()
    let harness = try RelayHarness(stub: stub, port: port, devServer: devServer)
    await harness.load()
    return harness
  }

  func tearDown() {
    pipe.invalidate()
    stub.stop()
    try? FileManager.default.removeItem(at: root)
  }

  /// The frames of one socket, as `kind` or `kind:data` / `kind:code:reason` strings.
  func frames(of id: String) -> [String] {
    frames.compactMap { frame in
      switch frame {
      case .open(let open) where open.socketId == id: "open"
      case .message(let message) where message.socketId == id: "message:\(message.data)"
      case .close(let close) where close.socketId == id: "close:\(close.code):\(close.reason)"
      default: nil
      }
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    loaded?.resume()
    loaded = nil
  }
}

@MainActor
final class FrameLog {
  var frames: [SocketFrame] = []
}

/// A scheme task a test starts itself, recording the handler's answer. WebKit shows neither the
/// page nor a navigation delegate the status or headers of a custom scheme's response.
final class RecordingSchemeTask: NSObject, WKURLSchemeTask {
  let request: URLRequest
  private(set) var response: HTTPURLResponse?
  private(set) var body = Data()
  private(set) var ended = false

  init(_ request: URLRequest) {
    self.request = request
  }

  func didReceive(_ response: URLResponse) { self.response = response as? HTTPURLResponse }
  func didReceive(_ data: Data) { body.append(data) }
  func didFinish() { ended = true }
  func didFailWithError(_ error: any Error) { ended = true }
}

/// Records shell module calls and answers each with the clipboard's text.
@MainActor
final class RecordingModules: ShellModuleServing {
  var calls: [ShellCall] = []
  let declaredModules: [ShellModuleId: [ShellOpId]] = [.clipboard: [.clipboardRead]]

  func serve(_ call: ShellCall) async -> Result<JSONValue, ShellFailure> {
    calls.append(call)
    return .success(.object(["text": .string("clipboard text")]))
  }
}
