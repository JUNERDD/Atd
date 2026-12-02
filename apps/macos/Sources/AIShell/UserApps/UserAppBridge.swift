import AICore
import AppKit
import OSLog
import WebKit

/// The page's end of the user app bridge:
/// `await window.webkit.messageHandlers.atdApp.postMessage({ type, method, params })`.
/// A message is heard only from the main frame of `ai-userapp://<runtimeId>` (port 0) where
/// `runtimeId` is the app or plugin of the window whose current web view sent it; everything else
/// is refused before any parsing. It is decoded against the generated contract
/// (``UserAppMessage``) and handed to ``UserAppBridge``, never to the renderer's ``ShellBridge``.
/// WebKit pairs the reply with the message: a call resolves with its result, a post with null,
/// and either rejects with a message.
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
        isMainFrame: message.frameInfo.isMainFrame, appId: host.runtimeId)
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
/// window it was told the message came from, and every capability it grants is one the user sees:
/// links open after a confirmation, files only through the open and save panels. Those are the
/// shell modules' (``ShellModules``), which serve them as they serve the renderer, tasks and
/// plugins. A legacy app calls them directly, named by its app; a plugin surface's page calls
/// them through the service (R3, decision C36) with the identity of its window, so the broker
/// applies the plugin's declarations, consent, limits and audit before the modules serve it.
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
    case .post(.surfaceClose):
      // An app's window closes only from its own chrome or the renderer's `userApp.close`.
      guard host.runtime.isPluginSurface else {
        throw BridgeError("Only a plugin surface's page can close its window.")
      }
      windows?.close(host.key)
      return NSNull()
    case .call(.clipboardWrite(let params)):
      if let caller = host.pluginCaller {
        return try await invoke(
          "clipboard.write", params, as: UserAppClipboardWriteResult.self, for: caller)
      }
      try await BridgeError.from { () async throws(ShellFailure) in
        try await modules.writeClipboard(params.text)
      }
      return try Self.encode(UserAppClipboardWriteResult())
    case .call(.linkOpen(let params)):
      try await openLink(params.url, from: host)
      return try Self.encode(UserAppLinkOpenResult())
    case .call(.filesPick(let params)):
      if let caller = host.pluginCaller {
        return try await invoke("files.pick", params, as: UserAppFilesPickResult.self, for: caller)
      }
      // Each file up to the bridge's limit; a larger one fails the call.
      let input = ShellFilesPickInput(types: params.types, multiple: params.multiple)
      let files = try await BridgeError.from { () async throws(ShellFailure) in
        try await modules.pickFiles(input, for: .userApp(host))
      }
      let picked = files.map { UserAppFile(name: $0.name, bytesBase64: $0.bytesBase64) }
      return try Self.encode(UserAppFilesPickResult(files: picked))
    case .call(.filesSave(let params)):
      if let caller = host.pluginCaller {
        return try await invoke("files.save", params, as: UserAppFilesSaveResult.self, for: caller)
      }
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

  /// Opens a web link the page navigated to (a click) as its `link.open` does: once the user
  /// confirms it, seeing exactly where it goes.
  func openClickedLink(_ url: URL, from host: UserAppHost) async {
    do throws(BridgeError) {
      try await openLink(url.absoluteString, from: host)
    } catch {
      Self.log.info("A page's link was not opened: \(error.message, privacy: .public)")
    }
  }

  private func openLink(_ url: String, from host: UserAppHost) async throws(BridgeError) {
    if let caller = host.pluginCaller {
      _ = try await invoke(
        "links.open", UserAppLinkOpenParams(url: url), as: UserAppLinkOpenResult.self, for: caller)
      return
    }
    let modules = modules
    try await BridgeError.from { () async throws(ShellFailure) in
      try await modules.openLink(url, for: .userApp(host))
    }
  }

  /// A plugin surface's capability op through R3. The page's params and the op's input and
  /// output share their shapes (`capabilities-shell-ops.ts`), so they pass as they are, and the
  /// answer is checked against the page contract's result before it reaches the page.
  private func invoke<Output: Codable & Sendable>(
    _ op: String, _ input: some Encodable & Sendable, as output: Output.Type,
    for caller: PluginSurfaceCaller
  ) async throws(BridgeError) -> Any {
    let value: Output
    do {
      value = try await services.client().invokePluginSurfaceCapability(
        op, input: input, caller: caller, as: output)
    } catch {
      throw BridgeError(error.localizedDescription)
    }
    return try Self.encode(value)
  }

  // MARK: Diagnostics

  /// Buffers an app's report and sends the app's batch a second later, so a burst becomes one
  /// request. The service keeps diagnostics for apps only (`/v1/apps/:appId/diagnostics`); a
  /// plugin surface's report goes to the shell's log.
  private func record(_ report: UserAppAppErrorPost, from host: UserAppHost) {
    guard case .app(let runtime) = host.runtime else {
      let key = host.key.storageKey
      return Self.log.info(
        "\(key, privacy: .public) page error: \(report.message, privacy: .private)")
    }
    let kind = UserAppDiagnostic.Kind(rawValue: report.kind.rawValue) ?? .error
    let entry = UserAppDiagnostic(
      kind: kind, message: report.message, stack: report.stack, version: runtime.version,
      at: .now)
    let appId = runtime.appId
    diagnostics[appId, default: UserAppDiagnosticBuffer()].append(entry, at: .now)
    guard flushing.insert(appId).inserted else { return }
    let version = runtime.version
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
