import CClipboardIcon
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// New copies and visible rows share requests. Network work stays off the archive
/// actor, the main actor and Swift's cooperative thread pool.
final class ClipboardIcons {
  private let downloads = OperationQueue()
  private var pending: [String: Task<Data?, Never>] = [:]
  private var failed: [String: Date] = [:]

  init() {
    downloads.maxConcurrentOperationCount = 3
    downloads.qualityOfService = .utility
  }

  func cancelPending() {
    for task in pending.values { task.cancel() }
    pending.removeAll()
    failed.removeAll()
  }

  /// Only a newly archived record is eligible. Never revisit older domains
  /// when restoring a history or when the user opts in to prefetching.
  func prepare(for item: ClipboardArchive.Entry, archive: ClipboardArchive, siteIcons: Bool) {
    if item.kind == .file {
      ClipboardFileIcon.prepare(item.files)
    } else if siteIcons, item.kind == .link {
      _ = request(for: item, archive: archive, prefetch: true)
    }
  }

  func image(for item: ClipboardArchive.Entry, archive: ClipboardArchive, localOnly: Bool) async
    -> Data?
  {
    if item.kind == .file, let url = item.files.first {
      return await ClipboardFileIcon.png(for: url)
    }
    if localOnly {
      guard item.kind == .link, let host = Self.host(item.text) else { return nil }
      if let task = pending[host] { return await task.value }
      return await archive.cachedIcon(for: host)
    }
    guard let task = request(for: item, archive: archive, prefetch: false) else { return nil }
    return await task.value
  }

  /// Register before the first suspension so a permission change or clear can
  /// also cancel a prefetch that hasn't yet reached the download queue.
  private func request(
    for item: ClipboardArchive.Entry, archive: ClipboardArchive, prefetch: Bool
  ) -> Task<Data?, Never>? {
    guard item.kind == .link, let host = Self.host(item.text) else { return nil }
    if let task = pending[host] { return task }
    if let until = failed[host], until > .now { return nil }
    // Skip speculative work while all slots are occupied. A visible row can
    // still request an icon later using the same bounded queue.
    guard pending.count < (prefetch ? downloads.maxConcurrentOperationCount : 24) else {
      return nil
    }
    let id = item.id
    let copiedAt = item.copiedAt
    let task = Task<Data?, Never>(priority: .utility) { [weak self, downloads] in
      defer {
        if !Task.isCancelled { self?.pending[host] = nil }
      }
      if let cached = await archive.cachedIcon(for: host) {
        return Task.isCancelled ? nil : cached
      }
      guard await archive.allowsIconDownload(id: id, copiedAt: copiedAt, prefetch: prefetch),
        !Task.isCancelled
      else { return nil }
      guard let png = await Self.fetch(host, on: downloads) else {
        if !Task.isCancelled { self?.recordFailure(host) }
        return nil
      }
      guard !Task.isCancelled else { return nil }
      await archive.storeIcon(png, for: host, id: id)
      return Task.isCancelled ? nil : png
    }
    pending[host] = task
    return task
  }

  private func recordFailure(_ host: String) {
    if failed.count >= 128 { failed.removeAll() }
    failed[host] = Date.now.addingTimeInterval(60)
  }

  nonisolated static func host(_ text: String) -> String? {
    let link = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard link.utf8.count <= 8192, !link.contains("\\"),
      let parts = URLComponents(string: link),
      let scheme = parts.scheme?.lowercased(), scheme == "https" || scheme == "http",
      parts.port == nil || parts.port == (scheme == "https" ? 443 : 80),
      parts.user == nil, parts.password == nil,
      let host = parts.url?.host?.lowercased(), host.utf8.count <= 253,
      host.contains("."), !host.hasSuffix("."), !host.utf8.contains(0),
      let suffix = host.split(separator: ".").last, suffix.count >= 2,
      suffix.allSatisfy({ $0.isASCII && $0.isLetter }),
      ![
        "local", "localhost", "localdomain", "internal", "intranet", "home", "lan", "corp",
        "private", "arpa", "example", "test", "invalid", "onion",
      ].contains(suffix)
    else { return nil }
    // The transport validates every DNS label and the actual peer address before connecting.
    return host
  }

  nonisolated private static func fetch(_ host: String, on queue: OperationQueue) async -> Data? {
    let progress = Progress(totalUnitCount: 1)
    return await withTaskCancellationHandler {
      await withCheckedContinuation { continuation in
        queue.addOperation {
          let image = progress.isCancelled ? nil : download(host, progress)
          continuation.resume(returning: image)
        }
      }
    } onCancel: {
      progress.cancel()
    }
  }

  nonisolated private static func download(_ host: String, _ progress: Progress) -> Data? {
    var bytes = [UInt8](repeating: 0, count: 256 * 1024)
    let count = withExtendedLifetime(progress) {
      let token = Unmanaged.passUnretained(progress).toOpaque()
      return host.withCString { name in
        bytes.withUnsafeMutableBufferPointer { buffer in
          atd_fetch_favicon(
            name, buffer.baseAddress, buffer.count,
            { raw in
              guard let raw else { return 1 }
              return Unmanaged<Progress>.fromOpaque(raw).takeUnretainedValue().isCancelled ? 1 : 0
            }, token)
        }
      }
    }
    guard count > 0, !progress.isCancelled,
      let source = CGImageSourceCreateWithData(Data(bytes.prefix(count)) as CFData, nil),
      let identifier = CGImageSourceGetType(source) as String?,
      [UTType.ico, .png, .jpeg, .gif, .webP].contains(where: { $0.identifier == identifier }),
      (1...32).contains(CGImageSourceGetCount(source)),
      let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = info[kCGImagePropertyPixelWidth] as? Int, (1...1024).contains(width),
      let height = info[kCGImagePropertyPixelHeight] as? Int, (1...1024).contains(height),
      let png = ClipboardCapture.png(source, size: 44), png.count <= 24 * 1024
    else { return nil }
    return png
  }
}

extension ClipboardArchive {
  /// Consent for visible icons alone does not permit a request on copy.
  fileprivate func allowsIconDownload(id: String, copiedAt: Double, prefetch: Bool) -> Bool {
    guard preferences.siteIcons, let entry = try? item(id), entry.copiedAt == copiedAt,
      entry.kind == .link
    else { return false }
    guard prefetch else { return true }
    guard preferences.enabled, preferences.prefetchIcons, let bundle = entry.sourceBundleId else {
      return false
    }
    return !ClipboardCapture.blocked(bundle, preferences.excluded)
  }
}
