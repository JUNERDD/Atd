import AICore
import Foundation

/// An archive entry identifies the file. Only the OS can decide if it is readable now.
final class ClipboardFilePreviews {
  private var active: Task<ClipboardFileThumbnail.Outcome, Never>?
  private var presentation = 0
  // Keep the picker URLs, never a remembered permission bit. These grants are not archived.
  private var appFolders: [String: URL] = [:]

  /// Files & Folders can manage access to other apps' data containers on macOS 27.
  /// Older systems still need the exact folder or file chosen in the system picker.
  private var supportsAppSettings: Bool {
    if #available(macOS 27, *) { return true }
    return false
  }

  func reset() {
    presentation += 1
    active?.cancel()
    active = nil
  }

  /// Keep just the selected archive identity. Deletion, expiry or a newer copy
  /// invalidates the request even if the same path still exists on disk.
  struct SettingsRequest {
    enum Status { case waiting, readable, expired }

    let sourceApp: SourceApp?
    let canObserveGrant: Bool
    let id: String
    let copiedAt: Double
    let index: Int
    let archive: ClipboardArchive

    private func selectedFile() async -> URL? {
      guard let item = try? await archive.item(id), item.copiedAt == copiedAt,
        item.files.indices.contains(index)
      else { return nil }
      return item.files[index]
    }

    func status() async -> Status {
      guard let file = await selectedFile() else { return .expired }
      // A later open can fail even when preflight already passed. In that case
      // another passing preflight cannot establish a new grant.
      guard canObserveGrant, await ClipboardFileThumbnail.becameReadable(file) else {
        return .waiting
      }
      return await selectedFile() == file ? .readable : .expired
    }
  }

  /// Never infer a grant from the foreground app's name or a substring of the file path.
  /// In particular, copied attachments in shared containers don't belong to just one app.
  struct SourceApp {
    let bundleID: String
    let name: String
    let folder: URL
    let relativeFolder: String

    init?(_ item: ClipboardArchive.Entry, file: URL) {
      guard let id = item.sourceBundleId, !id.isEmpty, id != ".", id != "..",
        id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".") }),
        ClipboardCapture.localFile(file), !file.hasDirectoryPath, !file.path.utf8.contains(0),
        !file.pathComponents.contains(".."), !file.pathComponents.contains(".")
      else { return nil }
      let home = FileManager.default.homeDirectoryForCurrentUser
      let relative = "Library/Containers/\(id)/Data"
      let root = home.appending(path: relative, directoryHint: .isDirectory)
      guard file.path.hasPrefix(root.path + "/") else { return nil }
      bundleID = id
      let displayName = item.source.components(separatedBy: .controlCharacters)
        .joined(separator: " ").trimmingCharacters(in: .whitespaces)
      name = displayName.isEmpty ? id : displayName
      folder = root
      relativeFolder = "~/" + relative
    }
  }

  func resolve(
    _ item: ClipboardArchive.Entry, params: ClipsFilePreviewParams, panels: SystemPanels,
    archive: ClipboardArchive, openSettings: (SettingsRequest) throws -> Bool
  ) async throws -> ClipsFilePreviewResult {
    let url = item.files[params.index]
    let session = presentation
    active?.cancel()
    active = nil
    if let png = item.filePreview {
      return .init(status: .snapshot, image: png.base64EncodedString(), icon: nil, sourceApp: nil)
    }

    let app = SourceApp(item, file: url)
    let previous = app.flatMap { appFolders[$0.bundleID] }
    var outcome = try await thumbnail(url, grant: previous)
    if case .denied(let atPreflight) = outcome, params.access != .automatic {
      // Recheck before leaving the panel. Access may have changed since the button appeared.
      guard try await archive.item(item.id).copiedAt == item.copiedAt, session == presentation,
        !Task.isCancelled
      else { throw CancellationError() }
      let picked: URL?
      switch params.access {
      case .application:
        if supportsAppSettings {
          let opened = try openSettings(
            SettingsRequest(
              sourceApp: app, canObserveGrant: atPreflight, id: item.id,
              copiedAt: item.copiedAt, index: params.index, archive: archive))
          return .init(
            status: opened ? .settingsOpened : .settingsFailed, image: nil, icon: nil,
            sourceApp: app?.name)
        }
        guard let app else { throw CancellationError() }
        picked = await panels.chooseClipboardAppFolder(app.folder, appName: app.name)
      case .file:
        picked = await panels.chooseClipboardFile(url)
      case .automatic:
        throw CancellationError()
      }
      guard let selected = picked else {
        return .init(status: .cancelled, image: nil, icon: nil, sourceApp: nil)
      }
      guard try await archive.item(item.id).copiedAt == item.copiedAt, session == presentation,
        !Task.isCancelled, ClipboardCapture.localFile(selected)
      else { throw CancellationError() }
      // A picker result is not allowed to change the record, even for a directory grant.
      if params.access == .application, let app {
        guard selected.hasDirectoryPath, selected.path == app.folder.path else {
          throw CancellationError()
        }
        // The selected folder remains useful even if the original has since disappeared.
        appFolders[app.bundleID] = selected
        outcome = try await thumbnail(url, grant: selected)
      } else {
        guard !selected.hasDirectoryPath, selected.path == url.path else {
          return .init(status: .mismatch, image: nil, icon: nil, sourceApp: nil)
        }
        outcome = try await thumbnail(selected, grant: selected)
      }
    }

    let status: ClipsFilePreviewResult.Status
    switch outcome {
    case .preview(let png):
      return .init(status: .ready, image: png.base64EncodedString(), icon: nil, sourceApp: nil)
    case .folder: status = .folder
    case .missing: status = .missing
    case .denied:
      if params.access == .automatic {
        status = supportsAppSettings ? .needsSettings : .unread
      } else {
        status = .denied
      }
    case .unsupported: status = .unsupported
    case .unavailable: status = .unavailable
    }
    let icon = await ClipboardFileIcon.png(for: url, large: true, folder: status == .folder)
    return .init(
      status: status, image: nil, icon: icon?.base64EncodedString(),
      sourceApp: status == .unread || status == .needsSettings ? app?.name : nil)
  }

  private func thumbnail(_ url: URL, grant: URL?) async throws -> ClipboardFileThumbnail.Outcome {
    let task = Task {
      let scoped = grant?.startAccessingSecurityScopedResource() == true
      defer { if scoped { grant?.stopAccessingSecurityScopedResource() } }
      // Even with a folder selection, preflight the individual file on every read.
      return await ClipboardFileThumbnail.generate(for: url, fromPicker: grant == url)
    }
    active = task
    let result = await withTaskCancellationHandler {
      await task.value
    } onCancel: {
      task.cancel()
    }
    guard active == task, !task.isCancelled else { throw CancellationError() }
    active = nil
    return result
  }
}
