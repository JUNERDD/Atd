import AICore
import AppKit

@MainActor
extension ClipboardArchive.Entry {
  /// Quick paste and explicit Copy must agree on the content type. In particular,
  /// a file's display path is not the file and a preview thumbnail is not the PNG.
  func paste(into target: WriteTarget) async -> TextWriteResult.NotOk.Reason? {
    if let image { return await ClipboardPaste.paste([image], as: .png, into: target) }
    if !files.isEmpty {
      return await ClipboardPaste.paste(files.map(\.dataRepresentation), as: .fileURL, into: target)
    }
    return await ClipboardPaste.type(
      text, into: target, mode: .cursor, typing: false, animation: false)
  }

  func copy(using arbiter: DeviceArbiter) async -> Bool {
    guard image != nil || !files.isEmpty else { return await arbiter.copyToClipboard(text) }
    var success = false
    arbiter.writeClipboard(as: .clipboardWrite) { board in
      board.clearContents()
      if let image {
        success = board.setData(image, forType: .png)
      } else {
        success = board.writeObjects(files as [NSURL])
      }
    }
    return success
  }
}
