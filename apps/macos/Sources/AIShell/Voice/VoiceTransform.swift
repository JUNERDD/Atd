import AICore
import AIRelay
import Foundation

/// Self-contained request-scoped `voice.transform` stream call without microphone or session state.
final class VoiceTransform {
  let id = UUID()
  private unowned let owner: VoiceCoordinator
  private weak var host: WebViewHost?
  private let document: Int
  private(set) var connectionId: String?
  private var task: Task<String, any Error>?
  private var stream: VoiceStream?
  private var continuation: CheckedContinuation<String, any Error>?
  private var cancelledError: String?
  private var isCancelled = false

  init(owner: VoiceCoordinator, host: WebViewHost, document: Int) {
    self.owner = owner
    self.host = host
    self.document = document
  }

  func belongs(to target: WebViewHost?) -> Bool { host === target }

  func cancel(error: String? = nil) {
    guard !isCancelled else { return }
    isCancelled = true
    cancelledError = error
    task?.cancel()
    stream?.close()
    stream = nil
    let failure = BridgeError(error ?? ShellStrings.shared.voice(.unavailable))
    continuation?.resume(throwing: failure)
    continuation = nil
  }

  func run(_ params: VoiceTransformParams) async throws(BridgeError) -> VoiceTransformResult {
    let work = Task<String, any Error> { [weak self] in
      guard let self else { throw BridgeError(ShellStrings.shared.voice(.unavailable)) }
      return try await self.execute(params)
    }
    task = work
    do {
      let text = try await withTaskCancellationHandler {
        try await work.value
      } onCancel: {
        Task { @MainActor [weak self] in self?.cancel() }
      }
      return VoiceTransformResult(text: text)
    } catch let error as BridgeError {
      throw error
    } catch {
      throw BridgeError(cancelledError ?? ShellStrings.shared.voice(.unavailable))
    }
  }

  private var stillValid: Bool {
    guard let shell = owner.shell, !isCancelled, !Task.isCancelled, !owner.locked,
      let host, host === shell.panelHost, host.document == document,
      host.isPageReady, !host.isClosed, shell.panel.isVisible
    else { return false }
    return true
  }

  private func failureError(_ fallback: VoiceStringKey = .unavailable) -> BridgeError {
    BridgeError(cancelledError ?? ShellStrings.shared.voice(fallback))
  }

  private func execute(_ params: VoiceTransformParams) async throws -> String {
    guard let shell = owner.shell, stillValid else { throw failureError() }
    let client = try await shell.services.client()
    let route = VoiceRoute(direction: "transform")
    let resolved = try await client.resolveVoice(route)
    guard stillValid, let profile = resolved.profile else { throw failureError() }
    connectionId = profile.connectionId
    let operationId = UUID().uuidString
    if !profile.consented {
      guard await owner.confirm(profile, route: route) else { throw failureError() }
      guard stillValid else { throw failureError() }
      try await client.allowVoice(route, profile: profile, operationId: operationId)
      guard stillValid else { throw failureError() }
    }
    let connection = VoiceStream(client: client)
    stream = connection
    defer {
      connection.close()
      if stream === connection { stream = nil }
    }
    return try await withCheckedThrowingContinuation { continuation in
      guard stillValid else {
        continuation.resume(throwing: failureError())
        return
      }
      self.continuation = continuation
      connection.onReply = { [weak self] reply in
        guard let self else { return }
        switch reply.type {
        case "ready":
          guard self.stillValid else { return self.finish(.failure(self.failureError())) }
          connection.transform(params)
        case "final":
          connection.close()
          guard let text = reply.text else {
            return self.finish(.failure(self.owner.error(.empty)))
          }
          self.finish(.success(text))
        default:
          self.finish(.failure(self.failureError()))
        }
      }
      connection.onFailure = { [weak self] code in
        guard let self else { return }
        self.finish(
          .failure(
            BridgeError(code ?? self.cancelledError ?? ShellStrings.shared.voice(.unavailable))))
      }
      connection.open(
        route, profile: profile, sessionId: UUID().uuidString, turnId: UUID().uuidString,
        operationId: operationId)
    }
  }

  private func finish(_ result: Result<String, BridgeError>) {
    stream?.close()
    stream = nil
    guard let continuation else { return }
    self.continuation = nil
    switch result {
    case .success(let text): continuation.resume(returning: text)
    case .failure(let error): continuation.resume(throwing: error)
    }
  }
}
