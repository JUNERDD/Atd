import AVFoundation
import Darwin
import Foundation

nonisolated enum ClipboardRecordingPreview {
  /// Only for an Atd movie just exported and copied. Never pass ordinary
  /// pasteboard file references or history entries through this background path.
  @concurrent
  static func png(for movie: URL) async -> Data? {
    guard !Task.isCancelled, let file = exportURL(movie) else { return nil }
    let fd = open(file.path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else { return nil }
    defer { close(fd) }

    var original = stat()
    var volume = statfs()
    guard fstat(fd, &original) == 0, original.st_mode & S_IFMT == S_IFREG,
      original.st_nlink == 1, original.st_size > 0, original.st_flags & UInt32(SF_DATALESS) == 0,
      fstatfs(fd, &volume) == 0, volume.f_flags & UInt32(MNT_LOCAL) != 0,
      let reference = (file as NSURL).fileReferenceURL(), unchanged(file, original)
    else { return nil }

    // Follow the exported file's identity through decoding. It is a self-contained
    // MP4, so the decoder never needs to resolve external media references.
    let asset = AVURLAsset(
      url: reference,
      options: [
        AVURLAssetOverrideMIMETypeKey: "video/mp4",
        AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue,
      ])
    let frames = RecordingFrameSource(
      asset: asset, maxLongEdge: CGFloat(ClipboardCapture.previewPixels))
    // The export already starts at the trim point, including very short clips.
    guard let frame = await frames.image(at: 0), !Task.isCancelled,
      let png = ClipboardFileThumbnail.encode(frame), unchanged(file, original)
    else { return nil }
    return png
  }

  private static func unchanged(_ file: URL, _ original: stat) -> Bool {
    var current = stat()
    return !Task.isCancelled && fstatat(AT_FDCWD, file.path, &current, AT_SYMLINK_NOFOLLOW_ANY) == 0
      && ClipboardFileThumbnail.unchanged(original, current)
  }

  private static func exportURL(_ movie: URL) -> URL? {
    let folder = movie.deletingLastPathComponent()
    let prefix = "recording-copy-"
    let name = folder.lastPathComponent
    guard ClipboardCapture.localFile(movie), movie.pathExtension == "mp4",
      name.hasPrefix(prefix), UUID(uuidString: String(name.dropFirst(prefix.count))) != nil,
      folder.deletingLastPathComponent().path == URL.temporaryDirectory.path
    else { return nil }
    // macOS may spell the trusted temporary root with /var. Resolve only that
    // root, keeping symlinks in the export directory or movie disallowed.
    guard let root = realpath(URL.temporaryDirectory.path, nil) else { return nil }
    defer { free(root) }
    return URL(fileURLWithFileSystemRepresentation: root, isDirectory: true, relativeTo: nil)
      .appending(component: name, directoryHint: .isDirectory)
      .appending(component: movie.lastPathComponent, directoryHint: .notDirectory)
  }
}
