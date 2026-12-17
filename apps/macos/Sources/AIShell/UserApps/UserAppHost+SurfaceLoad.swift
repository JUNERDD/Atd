import AICore
import Foundation
import WebKit

extension UserAppHost {
  /// One standalone plugin document. app.ready and the legacy first-show timeout may happen even
  /// when loading fails. A delivery receipt needs this exact navigation's successful main response
  /// and didFinish. A new navigation, teardown or WebContent crash invalidates the old receipt.
  final class SurfaceLoad {
    let navigation: WKNavigation
    private var responseOK = false
    private var outcome: Bool?
    private var waiter: CheckedContinuation<Bool, Never>?

    init(_ navigation: WKNavigation) { self.navigation = navigation }

    func observe(_ response: WKNavigationResponse, entry: URL) {
      guard response.isForMainFrame, outcome == nil else { return }
      // WebKit may deliver a plain URLResponse for ai-userapp. Only the scheme
      // handler's successful local file path serves HTML. Refusals always use JSON.
      let head = response.response
      let status = (head as? HTTPURLResponse)?.statusCode
      responseOK =
        entry.scheme == UserAppOrigin.scheme && head.url == entry && response.canShowMIMEType
        && RendererMIMEType.isHTML(head.mimeType) && (status == nil || status == 200)
    }

    func finish(_ navigation: WKNavigation?, success: Bool) {
      guard navigation === self.navigation, outcome == nil else { return }
      settle(success && responseOK)
    }

    func invalidate() { settle(false) }

    private func settle(_ delivered: Bool) {
      outcome = delivered
      let pending = waiter
      waiter = nil
      pending?.resume(returning: delivered)
    }

    func wait() async -> Bool {
      if let outcome { return outcome }
      guard waiter == nil else { return false }
      return await withTaskCancellationHandler {
        await withCheckedContinuation { continuation in
          waiter = continuation
        }
      } onCancel: {
        Task { @MainActor [weak self] in
          guard let self else { return }
          self.waiter?.resume(returning: false)
          self.waiter = nil
        }
      }
    }
  }
}
