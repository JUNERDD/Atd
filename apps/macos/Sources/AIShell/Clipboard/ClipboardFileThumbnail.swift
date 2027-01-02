import Darwin
import Foundation
import ImageIO
import QuickLookThumbnailing
import UniformTypeIdentifiers

nonisolated enum ClipboardFileThumbnail {
  enum Outcome: Sendable {
    case preview(Data)
    case folder
    case missing
    case denied(atPreflight: Bool)
    case unsupported
    case unavailable
  }

  private enum Preflight {
    case regular(stat)
    case stopped(Outcome)
  }

  /// Repeat only the non-prompting checks that failed before the Settings visit.
  /// Never open a file or ask Quick Look to render it from the guide.
  @concurrent
  static func becameReadable(_ url: URL) async -> Bool {
    if case .regular = preflight(url, fromPicker: false) { return true }
    return false
  }

  private static func preflight(_ url: URL, fromPicker: Bool) -> Preflight {
    guard !Task.isCancelled else { return .stopped(.unavailable) }
    let path = url.path
    guard ClipboardCapture.localFile(url), !path.utf8.contains(0),
      !url.pathComponents.contains(".."), !path.hasPrefix("//")
    else { return .stopped(.unsupported) }
    if url.hasDirectoryPath { return .stopped(.folder) }
    if !fromPicker {
      guard localPath(url) else { return .stopped(.unavailable) }
      guard faccessat(AT_FDCWD, path, R_OK, AT_SYMLINK_NOFOLLOW_ANY) == 0 else {
        return .stopped(failure(errno, atPreflight: true))
      }
    }
    guard !Task.isCancelled else { return .stopped(.unavailable) }
    var info = stat()
    guard fstatat(AT_FDCWD, path, &info, AT_SYMLINK_NOFOLLOW_ANY) == 0 else {
      return .stopped(failure(errno, atPreflight: true))
    }
    if info.st_mode & S_IFMT == S_IFDIR { return .stopped(.folder) }
    guard info.st_mode & S_IFMT == S_IFREG else { return .stopped(.unsupported) }
    return .regular(info)
  }

  /// Only the current selection in the visible clipboard window reaches this path.
  @concurrent
  static func generate(for url: URL, fromPicker: Bool) async -> Outcome {
    let path = url.path
    let original: stat
    switch preflight(url, fromPicker: fromPicker) {
    case .stopped(let reason): return reason
    case .regular(let info): original = info
    }
    // Opening an evicted file, even to sniff its format, can start a download.
    guard original.st_size > 0, original.st_flags & UInt32(SF_DATALESS) == 0,
      let values = try? url.resourceValues(forKeys: [
        .volumeIsLocalKey, .isAliasFileKey, .isUbiquitousItemKey,
        .ubiquitousItemDownloadingStatusKey,
      ]),
      values.volumeIsLocal == true, values.isAliasFile != true,
      values.isUbiquitousItem != true || values.ubiquitousItemDownloadingStatus == .current
    else { return .unavailable }
    guard let type = UTType(filenameExtension: url.pathExtension) else { return .unsupported }
    let isImage = type.conforms(to: .image)
    guard isImage || documentTypes.contains(where: { type.conforms(to: $0) }) else {
      return .unsupported
    }
    guard !Task.isCancelled, !isImage || original.st_size <= 32 * 1024 * 1024 else {
      return .unavailable
    }
    let fd = open(path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else { return failure(errno, atPreflight: false) }
    defer { close(fd) }
    var opened = stat()
    guard fstat(fd, &opened) == 0, unchanged(original, opened) else { return .unavailable }

    let bytes: Data
    if isImage {
      // Never send rejected or oversized images through a second decoder.
      let file = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
      guard let data = try? file.read(upToCount: Int(opened.st_size)), data.count == opened.st_size,
        !Task.isCancelled
      else { return .unavailable }
      guard let png = ClipboardCapture.filePreview(data) else { return .unavailable }
      bytes = png
    } else {
      guard let image = await DocumentThumbnail(url: url).image(), !Task.isCancelled,
        let png = encode(image)
      else { return .unavailable }
      bytes = png
    }

    // Quick Look takes a URL, not a descriptor. Discard a result if the path was replaced
    // or the selected file changed while a provider was reading it.
    var current = stat()
    guard !Task.isCancelled,
      fstatat(AT_FDCWD, path, &current, AT_SYMLINK_NOFOLLOW_ANY) == 0,
      unchanged(original, current)
    else { return .unavailable }
    return .preview(bytes)
  }

  private static let documentTypes: [UTType] = [
    .pdf, .text, .compositeContent, .presentation, .spreadsheet, .movie, .audio,
  ]

  /// A file URL can name a network mount. Check the kernel's cached mount table before
  /// looking up any component on disk. This still permits already-mounted local drives.
  private static func localPath(_ url: URL) -> Bool {
    let parts = url.pathComponents.dropFirst().filter { $0 != "." && $0 != "/" }
    guard let first = parts.first?.lowercased(),
      !["network", "net", "home", "dev"].contains(first)
    else { return false }
    let path = "/" + parts.joined(separator: "/").lowercased()
    var mounts: UnsafeMutablePointer<statfs>?
    let count = getmntinfo_r_np(&mounts, MNT_NOWAIT)
    guard count > 0, let mounts else { return false }
    defer { free(mounts) }
    var local = first != "volumes"
    var matched = 1
    for mount in UnsafeBufferPointer(start: mounts, count: Int(count)) {
      let root = withUnsafeBytes(of: mount.f_mntonname) {
        String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self).lowercased()
      }
      guard root.count > matched, path == root || path.hasPrefix(root + "/") else { continue }
      matched = root.count
      local = mount.f_flags & UInt32(MNT_LOCAL | MNT_AUTOMOUNTED) == UInt32(MNT_LOCAL)
    }
    return local
  }

  static func unchanged(_ original: stat, _ current: stat) -> Bool {
    original.st_dev == current.st_dev && original.st_ino == current.st_ino
      && original.st_size == current.st_size && current.st_flags & UInt32(SF_DATALESS) == 0
      && original.st_mtimespec.tv_sec == current.st_mtimespec.tv_sec
      && original.st_mtimespec.tv_nsec == current.st_mtimespec.tv_nsec
  }

  private static func failure(_ code: Int32, atPreflight: Bool) -> Outcome {
    switch code {
    case ENOENT, ENOTDIR: .missing
    case EPERM, EACCES: .denied(atPreflight: atPreflight)
    case ELOOP: .unsupported
    default: .unavailable
    }
  }

  static func encode(_ image: CGImage) -> Data? {
    let bytes = NSMutableData()
    guard max(image.width, image.height) <= ClipboardCapture.previewPixels,
      let destination = CGImageDestinationCreateWithData(
        bytes, UTType.png.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination), !Task.isCancelled else { return nil }
    if bytes.length <= ClipboardCapture.previewBytes { return bytes as Data }
    return ClipboardCapture.filePreview(bytes as Data)
  }
}

/// Serialize registration and cancellation so a cancellation can't arrive between the task
/// check and submission to Quick Look. Only the rendered image leaves the request's actor.
private actor DocumentThumbnail {
  private let request: QLThumbnailGenerator.Request
  private var pending: CheckedContinuation<CGImage?, Never>?

  init(url: URL) {
    let side = ClipboardCapture.previewPixels
    request = QLThumbnailGenerator.Request(
      fileAt: url, size: CGSize(width: side, height: side), scale: 1,
      representationTypes: .thumbnail)
  }

  func image() async -> CGImage? {
    await withTaskCancellationHandler {
      guard !Task.isCancelled else { return nil }
      return await withCheckedContinuation { continuation in
        pending = continuation
        QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { result, error in
          let image = error == nil && result?.type == .thumbnail ? result?.cgImage : nil
          Task { await self.finish(image) }
        }
      }
    } onCancel: {
      Task { await self.cancel() }
    }
  }

  private func cancel() {
    guard pending != nil else { return }
    QLThumbnailGenerator.shared.cancel(request)
    finish(nil)
  }

  private func finish(_ image: CGImage?) {
    pending?.resume(returning: image)
    pending = nil
  }
}
