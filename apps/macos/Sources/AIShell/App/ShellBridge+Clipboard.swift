import AICore
import Foundation

extension ShellBridge {
  static func handleClipboard(
    _ call: NativeCall, from host: WebViewHost, document: Int, shell: ShellController
  ) async throws(BridgeError) -> JSONValue {
    let window = shell.clipboard
    let history = window.history
    let archive = history.archive
    let settings = host === shell.settings.host
    guard settings || host === window.host, host.document == document, !host.isClosed else {
      throw BridgeError("Clipboard operation unavailable.")
    }
    do {
      // The Settings page receives only preferences and aggregate counts.
      // No record, image, paste target or output operation crosses this boundary.
      if settings {
        switch call {
        case .clipsPreferences: return try encode(await history.settings())
        case .clipsConfigure, .clipsClear, .clipsRetry, .clipsOpen:
          guard shell.settings.isKey else { throw CancellationError() }
        default: throw CancellationError()
        }
      }
      switch call {
      case .clipsOpen:
        guard settings, window.available else { throw CancellationError() }
        window.open()
      case .clipsState(let params):
        return try encode(await history.state(params))
      case .clipsContent(let params):
        let session = window.presentationID
        guard window.isPresented, host === window.host,
          let result = try? await archive.content(params),
          window.isPresented, session == window.presentationID,
          host.document == document, host === window.host, !host.isClosed
        else { throw CancellationError() }
        return try encode(result)
      case .clipsRetry:
        guard settings || window.isKey else { throw CancellationError() }
        try await history.retry()
      case .clipsFilePreview(let params):
        let session = window.presentationID
        guard window.isPresented, host === window.host,
          let item = try? await archive.item(params.id), item.kind == .file,
          item.copiedAt == params.copiedAt, item.files.indices.contains(params.index),
          host.document == document, window.isPresented, session == window.presentationID,
          params.access == .automatic || (window.isKey && window.available)
        else { throw CancellationError() }
        let result = try await window.previews.resolve(
          item, params: params, panels: shell.systemPanels, archive: archive
        ) { request in
          guard host === window.host, host.document == document, !host.isClosed,
            session == window.presentationID
          else { throw CancellationError() }
          return try window.openFilePrivacySettings(request)
        }
        guard await archive.isCurrent(item),
          window.isPresented, session == window.presentationID,
          host === window.host, host.document == document
        else { throw CancellationError() }
        return try encode(result)
      case .clipsIcon(let params):
        let session = window.presentationID
        guard params.localOnly || window.isPresented,
          let item = try? await archive.iconItem(params.id),
          params.localOnly || (window.isPresented && session == window.presentationID),
          host.document == document
        else { throw CancellationError() }
        let data: Data?
        if item.kind == .image {
          data = window.isPresented ? await archive.thumbnail(for: item) : nil
        } else {
          data = await history.icon(for: item, localOnly: params.localOnly)
        }
        guard params.localOnly || (window.isPresented && session == window.presentationID),
          host === window.host, host.document == document, !host.isClosed
        else { throw CancellationError() }
        return try encode(ClipsIconResult(image: data?.base64EncodedString()))
      case .clipsImage(let params):
        let session = window.presentationID
        let warming = !window.isPresented
        guard let item = await archive.picture(params.id, firstOnly: warming),
          let preview = await ClipboardCapture.picturePreview(for: item)
        else { throw BridgeError("Image unavailable.") }
        // The default picture can finish decoding across a summon. Recheck
        // its identity and ordering after a pin, deletion or another copy.
        let firstOnly = warming || !window.isPresented || session != window.presentationID
        guard await archive.isCurrent(item, firstOnly: firstOnly),
          firstOnly || (window.isPresented && session == window.presentationID),
          host === window.host, host.document == document, !host.isClosed
        else { throw BridgeError("Image unavailable.") }
        return try encode(ClipsImageResult(image: preview))
      case .clipsClose:
        if window.isPresented { window.dismiss() }
      case .clipsClear:
        guard settings || window.isKey else { throw CancellationError() }
        try await history.clear()
      case .clipsConfigure(let params):
        guard settings || window.isKey else { throw CancellationError() }
        return try encode(try await history.configure(params))
      case .clipsAction(let params):
        let presentation = window.presentationID
        func checkPresentation() throws {
          guard host === window.host, host.document == document, window.available, window.isKey,
            window.isPresented, presentation == window.presentationID
          else { throw CancellationError() }
        }
        try checkPresentation()
        switch params.action {
        case .pin:
          try await archive.pin(params.id)
          history.changed?()
        case .delete:
          try await archive.remove(params.id)
          history.changed?()
        case .attach, .copy, .paste:
          let item = try await archive.item(params.id)
          try checkPresentation()
          if params.action == .attach {
            window.attach(item)
            break
          }
          let outcome = try await window.deliver(
            item, mode: params.action == .paste ? .paste : .copy)
          return try encode(ClipsActionResult(outcome: outcome))
        }
        return try encode(ClipsActionResult(outcome: .done))
      case .clipsOutput(let params):
        guard window.isPresented, window.isKey else { throw CancellationError() }
        let item = ClipboardArchive.Entry(
          source: "", sourceBundleId: nil, kind: .text, text: params.text)
        let outcome = try await window.deliver(item, mode: params.paste ? .paste : .copy)
        return try encode(ClipsActionResult(outcome: outcome))
      default: throw BridgeError("Unknown clipboard call.")
      }
      return try encode(NativeEmpty())
    } catch {
      throw BridgeError("Clipboard action unavailable.")
    }
  }
}
