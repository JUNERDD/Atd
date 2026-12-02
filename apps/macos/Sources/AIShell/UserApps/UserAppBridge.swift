import AICore
import AppKit
import OSLog
import WebKit

/// The page's end of the user app bridge:
/// `await window.webkit.messageHandlers.atdApp.postMessage({ type, method, params })`.
/// A message is heard only from the main frame of `ai-userapp://<appId>` (port 0) where `appId`
/// is the app of the window whose current web view sent it; everything else is refused before
/// any parsing. It is decoded against the generated contract (``UserAppMessage``) and handed to
/// ``UserAppBridge``, never to the renderer's ``ShellBridge``. WebKit pairs the reply with the
/// message: a call resolves with its result, a post with null, and either rejects with a message.
final class UserAppMessageHandler: NSObject, WKScriptMessageHandlerWithReply {
  private let bridge: UserAppBridge
  private static let log = Logger(subsystem: "com.junerdd.ai", category: "user-apps")

  init(bridge: UserAppBridge) {
    self.bridge = bridge
  }

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
  ) {
    let origin = message.frameInfo.securityOrigin
    guard let host = bridge.windows?.host(for: message.webView),
      UserAppOrigin.isTrustedSender(
        scheme: origin.protocol, host: origin.host, port: origin.port,
        isMainFrame: message.frameInfo.isMainFrame, appId: host.appId)
    else {
      Self.log.error("Refused an app bridge message from an untrusted sender.")
      return replyHandler(nil, "The app bridge refused this sender.")
    }
    let decoded: UserAppMessage
    do {
      guard JSONSerialization.isValidJSONObject(message.body) else {
        throw BridgeError("The message is not a JSON object.")
      }
      let data = try JSONSerialization.data(withJSONObject: message.body)
      decoded = try JSONDecoder().decode(UserAppMessage.self, from: data)
    } catch {
      Self.log.error(
        "Refused an app bridge message: \(String(describing: error), privacy: .public)")
      return replyHandler(nil, "The app bridge refused the message: invalid message.")
    }
    Task {
      do throws(BridgeError) {
        replyHandler(try await bridge.receive(decoded, from: host), nil)
      } catch {
        replyHandler(nil, String(error.message.prefix(2000)))
      }
    }
  }
}

/// The one dispatcher of the user app contract (`user-app-contract.ts`). It acts only for the
/// app it was told the message came from, and every capability it grants is one the user sees:
/// links open after a confirmation, files only through the open and save panels. Those are the
/// shell modules' (``ShellModules``), which serve them as they serve the renderer, tasks and
/// plugins, naming the app.
final class UserAppBridge {
  static let messageHandler = UserAppBridgeContract.messageHandler

  weak var windows: UserAppWindows?
  private let services: ShellServices
  private let modules: ShellModules
  private var diagnostics: [String: UserAppDiagnosticBuffer] = [:]
  private var flushing: Set<String> = []
  private static let log = Logger(subsystem: "com.junerdd.ai", category: "user-apps")

  init(services: ShellServices, windows: UserAppWindows, modules: ShellModules) {
    self.services = services
    self.windows = windows
    self.modules = modules
  }

  /// The reply value: the call's result as a JSON object, or `NSNull` for a post.
  func receive(_ message: UserAppMessage, from host: UserAppHost) async throws(BridgeError)
    -> Any
  {
    let modules = modules
    switch message {
    case .post(.appReady):
      host.pageDidBecomeReady()
      return NSNull()
    case .post(.appError(let report)):
      record(report, from: host)
      return NSNull()
    case .post(.windowDragRegions(let params)):
      host.setDragRegions(params.rects)
      return NSNull()
    case .call(.clipboardWrite(let params)):
      try await BridgeError.from { () async throws(ShellFailure) in
        try await modules.writeClipboard(params.text)
      }
      return try Self.encode(UserAppClipboardWriteResult())
    case .call(.linkOpen(let params)):
      try await BridgeError.from { () async throws(ShellFailure) in
        try await modules.openLink(params.url, for: .userApp(host))
      }
      return try Self.encode(UserAppLinkOpenResult())
    case .call(.filesPick(let params)):
      // Each file up to the bridge's limit; a larger one fails the call.
      let input = ShellFilesPickInput(types: params.types, multiple: params.multiple)
      let files = try await BridgeError.from { () async throws(ShellFailure) in
        try await modules.pickFiles(input, for: .userApp(host))
      }
      let picked = files.map { UserAppFile(name: $0.name, bytesBase64: $0.bytesBase64) }
      return try Self.encode(UserAppFilesPickResult(files: picked))
    case .call(.filesSave(let params)):
      guard
        let file = SavedFile.bytes(
          suggestedName: params.suggestedName, base64: params.bytesBase64,
          maxBytes: UserAppBridgeContract.maxFileBytes)
      else { throw BridgeError("The file content is not valid base64 of at most 8 MiB.") }
      let saved = try await BridgeError.from { () async throws(ShellFailure) in
        try await modules.saveFile(file)
      }
      return try Self.encode(UserAppFilesSaveResult(saved: saved))
    }
  }

  // MARK: Diagnostics

  /// Buffers a report and sends the app's batch a second later, so a burst becomes one request.
  private func record(_ report: UserAppAppErrorPost, from host: UserAppHost) {
    let kind = UserAppDiagnostic.Kind(rawValue: report.kind.rawValue) ?? .error
    let entry = UserAppDiagnostic(
      kind: kind, message: report.message, stack: report.stack, version: host.runtime.version,
      at: .now)
    diagnostics[host.appId, default: UserAppDiagnosticBuffer()].append(entry, at: .now)
    guard flushing.insert(host.appId).inserted else { return }
    let appId = host.appId
    let version = host.runtime.version
    Task {
      try? await Task.sleep(for: .seconds(1))
      flushing.remove(appId)
      guard let batch = diagnostics[appId]?.drain(version: version, at: .now), !batch.isEmpty
      else { return }
      do {
        try await services.client().postAppDiagnostics(appId: appId, entries: batch)
      } catch {
        let reason = String(describing: error)
        Self.log.error("App diagnostics were not sent: \(reason, privacy: .public)")
      }
    }
  }

  private static func encode(_ value: some Encodable) throws(BridgeError) -> Any {
    do {
      return try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    } catch {
      throw BridgeError("The reply could not be encoded.")
    }
  }
}
