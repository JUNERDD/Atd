import AICore
import AppKit

/// No pasteboard access until opt-in. Every start, resume and exclusion change establishes
/// a new baseline, so an item copied before consent cannot enter the archive later.
final class ClipboardHistory {
  let archive: ClipboardArchive
  let icons = ClipboardIcons()
  private let arbiter: DeviceArbiter
  private var preferences = ClipboardArchive.Preferences()
  private var lastChange = 0
  private var activation: NSObjectProtocol?
  private var previousBundle: String?
  private var polling: Task<Void, Never>?
  private var maintenance: Task<Void, Never>?
  private var load: Task<Void, Never>?
  private var storageError = false
  private var configuring = false
  private var denied = false
  private var captureEpoch = 0
  private var covers: [String: Task<Void, Never>] = [:]
  var changed: (() -> Void)?

  init(directory: URL, arbiter: DeviceArbiter) {
    archive = ClipboardArchive(directory: directory)
    self.arbiter = arbiter
  }

  isolated deinit {
    icons.cancelPending()
    for task in covers.values { task.cancel() }
    if let activation { NSWorkspace.shared.notificationCenter.removeObserver(activation) }
    polling?.cancel()
    maintenance?.cancel()
    load?.cancel()
  }

  func start() {
    arbiter.onCaptureCopy = { [weak self] media in self?.copiedMedia(media) }
    arbiter.onClipboardRelease = { [weak self] in
      guard let self, preferences.enabled else { return }
      lastChange = NSPasteboard.general.changeCount
    }
    load = Task { [weak self, archive] in
      do {
        let prefs = try await archive.load()
        self?.apply(prefs)
      } catch {
        self?.failed()
      }
    }
    maintenance = Task { [weak self, archive] in
      while !Task.isCancelled {
        do { try await Task.sleep(for: .seconds(60)) } catch { return }
        do {
          if try await archive.maintain() { self?.changed?() }
        } catch { self?.failed() }
      }
    }
  }

  private func apply(_ next: ClipboardArchive.Preferences) {
    captureEpoch += 1
    polling?.cancel()
    if let activation { NSWorkspace.shared.notificationCenter.removeObserver(activation) }
    activation = nil
    previousBundle = nil
    preferences = next
    denied = false
    guard next.enabled else { return }
    lastChange = NSPasteboard.general.changeCount
    previousBundle = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
    activation = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { [weak self] note in
      let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
      let bundle = app?.bundleIdentifier
      MainActor.assumeIsolated { self?.activated(bundle) }
    }
    polling = Task { [weak self] in
      while !Task.isCancelled {
        do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
        await self?.observe()
      }
    }
  }

  // A copy made just before switching away from a blocked app must not be
  // attributed to the next foreground app at the next tick.
  private func activated(_ bundle: String?) {
    guard preferences.enabled else { return }
    if previousBundle.map({ ClipboardCapture.blocked($0, preferences.excluded) }) ?? true {
      lastChange = NSPasteboard.general.changeCount
    }
    previousBundle = bundle
  }

  private var canRecord: Bool {
    guard preferences.enabled, !configuring, !storageError else { return false }
    if #available(macOS 15.4, *) {
      let board = NSPasteboard.general
      let blocked = board.accessBehavior == .alwaysDeny || board.accessBehavior == .ask
      if blocked != denied {
        denied = blocked
        if blocked {
          captureEpoch += 1
          cancelPreparation()
        }
        lastChange = board.changeCount
        changed?()
      }
      if denied { return false }
    }
    return true
  }

  private func copiedMedia(_ media: CaptureCopy) {
    guard canRecord,
      let captured = ClipboardCapture.copiedMedia(media, excluding: preferences.excluded)
    else { return }
    // The claim ends synchronously. A clear or preference change before the
    // deferred append must also discard this pending copy.
    Task { [weak self, captureEpoch] in
      guard let self, self.captureEpoch == captureEpoch, !configuring else { return }
      if case .recording(let url) = media {
        await append(captured, recording: url)
      } else {
        await append(captured)
      }
    }
  }

  func observe() async {
    // Do not sample while a pending change may revoke recording or exclude another app.
    // If the archive declines the change, the next tick keeps the previous baseline.
    guard !Task.isCancelled, canRecord else { return }
    let board = NSPasteboard.general
    let generation = board.changeCount
    guard generation != lastChange else { return }
    lastChange = generation
    guard !arbiter.isHeld(.clipboard),
      let captured = ClipboardCapture.read(
        board, generation: generation, excluding: preferences.excluded,
        fileSnapshots: preferences.fileSnapshots),
      !Task.isCancelled
    else { return }
    await append(captured)
  }

  private func append(_ captured: ClipboardCapture, recording: URL? = nil) async {
    let epoch = captureEpoch
    do {
      guard let entry = try await archive.append(captured) else { return }
      changed?()
      guard epoch == captureEpoch, !configuring, !storageError, preferences.enabled else { return }
      icons.prepare(
        for: entry, archive: archive,
        siteIcons: preferences.siteIcons && preferences.prefetchIcons)
      if let recording, preferences.recordingCovers, preferences.fileSnapshots {
        prepareCover(recording, entry: entry)
      }
    } catch { failed() }
  }

  // Only the successful Atd export path supplies a recording URL. A regular
  // file reference, even one with the same name, never triggers a read.
  private func prepareCover(_ url: URL, entry: ClipboardArchive.Entry) {
    covers[entry.id]?.cancel()
    covers[entry.id] = Task(priority: .utility) { [weak self, archive] in
      defer { if !Task.isCancelled { self?.covers[entry.id] = nil } }
      guard let png = await ClipboardRecordingPreview.png(for: url), !Task.isCancelled,
        let self, self.preferences.recordingCovers, !self.configuring
      else { return }
      // A failed optional cover must not invalidate the copied file.
      if (try? await archive.storeCover(png, for: entry)) == true { self.changed?() }
    }
  }

  private func cancelPreparation() {
    icons.cancelPending()
    for task in covers.values { task.cancel() }
    covers.removeAll()
  }

  func configure(_ params: ClipsConfigureParams) async throws -> ClipsConfigureResult {
    await load?.value
    // A stale retention or exclusion edit in either window must never resume capture.
    guard !configuring else { throw CancellationError() }
    var next = preferences
    if let enabled = params.enabled { next.enabled = enabled }
    if let fileSnapshots = params.fileSnapshots {
      next.fileSnapshots = fileSnapshots
      if !fileSnapshots { next.recordingCovers = false }
    }
    if let recordingCovers = params.recordingCovers { next.recordingCovers = recordingCovers }
    if let siteIcons = params.siteIcons {
      next.siteIcons = siteIcons
      if !siteIcons { next.prefetchIcons = false }
    }
    if let prefetchIcons = params.prefetchIcons { next.prefetchIcons = prefetchIcons }
    if let days = params.days { next.days = days }
    if let maxItems = params.maxItems { next.maxItems = maxItems }
    if let limit = params.maxMiB { next.maxMiB = limit }
    if let apps = params.addExcluded {
      var known = Set(next.excluded.map { $0.bundleId.lowercased() })
      for app in apps where known.insert(app.bundleId.lowercased()).inserted {
        next.excluded.append(.init(bundleId: app.bundleId, name: app.name))
      }
    }
    if let bundle = params.removeExcluded {
      next.excluded.removeAll { $0.bundleId == bundle }
    }
    configuring = true
    if !next.enabled || params.addExcluded != nil || params.prefetchIcons == false
      || params.siteIcons == false || params.recordingCovers == false
      || params.fileSnapshots == false
    {
      cancelPreparation()
    }
    defer {
      configuring = false
      changed?()
    }
    let pending: Int
    do {
      pending = try await archive.configure(next, confirmRemoval: params.confirmRemoval)
    } catch CocoaError.validationMissingMandatoryProperty {
      throw CocoaError(.validationMissingMandatoryProperty)
    } catch {
      var paused = await archive.preferences
      paused.enabled = false
      apply(paused)
      failed()
      throw error
    }
    if pending == 0 {
      apply(next)
      storageError = false
    }
    return .init(pendingRemoval: pending)
  }

  func icon(for item: ClipboardArchive.Entry, localOnly: Bool) async -> Data? {
    guard !configuring, !storageError, item.kind == .file || preferences.siteIcons else {
      return nil
    }
    return await icons.image(for: item, archive: archive, localOnly: localOnly)
  }

  // Refreshing a snapshot alone cannot restart a failed initial load or verify a failed write.
  func retry() async throws {
    await load?.value
    guard storageError, !configuring else { return }
    configuring = true
    defer {
      configuring = false
      changed?()
    }
    let next = try await archive.load()
    if next.enabled {
      _ = try await archive.configure(next, confirmRemoval: nil)
    }
    apply(next)
    storageError = false
  }

  func clear() async throws {
    cancelPreparation()
    await load?.value
    captureEpoch += 1
    if preferences.enabled { lastChange = NSPasteboard.general.changeCount }
    defer { changed?() }
    do { try await archive.clear() } catch {
      failed()
      throw error
    }
  }

  func settings() async -> ClipsPreferencesResult {
    await load?.value
    let counts: ClipboardStore.Usage
    do { counts = try await archive.usage() } catch {
      failed()
      counts = .empty
    }
    return .init(
      enabled: preferences.enabled, siteIcons: preferences.siteIcons,
      prefetchIcons: preferences.prefetchIcons,
      fileSnapshots: preferences.fileSnapshots, recordingCovers: preferences.recordingCovers,
      days: preferences.days,
      maxItems: preferences.maxItems, maxMiB: preferences.maxMiB,
      itemCount: counts.total, pinnedCount: counts.pinned,
      usedBytes: counts.bytes, pinnedBytes: counts.pinnedBytes,
      excluded: preferences.excluded.map { .init(bundleId: $0.bundleId, name: $0.name) },
      denied: denied, storageError: storageError)
  }

  func state(_ params: ClipsStateParams) async -> ClipsStateResult {
    await load?.value
    let page: ClipboardStore.Page
    do {
      if params.offset == 0, try await archive.prune() { changed?() }
      page = try await archive.list(params)
    } catch {
      failed()
      page = .init(records: [], matched: 0, locatedIndex: nil, revision: 0, usage: .empty)
    }
    let counts = page.usage
    return .init(
      revision: page.revision, matchedCount: page.matched, locatedIndex: page.locatedIndex,
      records: page.records,
      enabled: preferences.enabled, siteIcons: preferences.siteIcons,
      prefetchIcons: preferences.prefetchIcons,
      fileSnapshots: preferences.fileSnapshots, recordingCovers: preferences.recordingCovers,
      days: preferences.days,
      maxItems: preferences.maxItems, maxMiB: preferences.maxMiB,
      itemCount: counts.total, pinnedCount: counts.pinned,
      usedBytes: counts.bytes, pinnedBytes: counts.pinnedBytes,
      excluded: preferences.excluded, denied: denied, storageError: storageError)
  }

  private func failed() {
    if storageError { return }
    cancelPreparation()
    storageError = true
    changed?()
  }
}
