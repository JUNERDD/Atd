import AICore
import AppKit

/// A non-activating window with its own renderer. Only a summon records the originating
/// field. Neither a menu nor a return from the app picker changes the target.
final class ClipboardWindow: NSObject, NSWindowDelegate {
  private weak var shell: ShellController?
  private(set) var host: WebViewHost?
  private var panel: ShellPanel?
  private var stage: WindowLoadingStage?
  private let handoff = KeyboardHandoff()
  private var reading: Task<Void, Never>?
  private var target: ShortcutCommandEvent.Target?
  private var delivering = false
  private var dismissal: ClipboardDismissal?
  private var systemPanelDepth = 0
  private var returnFromPicker = false
  private enum FileSettingsVisit { case opening, away }
  private var fileSettings: FileSettingsVisit?
  private(set) var presentationID = 0
  let history: ClipboardHistory
  let previews = ClipboardFilePreviews()

  init(shell: ShellController) {
    self.shell = shell
    history = ClipboardHistory(
      directory: shell.services.dataDirectory, arbiter: shell.deviceArbiter)
    super.init()
    history.changed = { [weak self] in
      guard let self else { return }
      host?.send(.clipsChanged(.init()))
      self.shell?.settings.host?.send(.clipsChanged(.init()))
    }
    NotificationCenter.default.addObserver(
      self, selector: #selector(screensChanged),
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
  }

  isolated deinit {
    reading?.cancel()
    stage?.stop()
    host?.close()
  }

  var isPresented: Bool { panel?.isPresented == true }
  var isKey: Bool { isPresented && panel?.isKeyWindow == true }
  var available: Bool {
    guard let shell else { return false }
    return !shell.systemPanels.isOpen && !shell.screenshots.isCapturing && !delivering
  }

  func open() {
    guard available, let shell else { return }
    // Start before the nonactivating panel takes the keyboard. Like a command
    // summon, give Chromium's web accessibility tree the key-release interval.
    let origin = !isPresented && SelectionReader.isTrusted ? shell.panelFocus.app : nil
    let request = origin.flatMap {
      shell.summoner.writeTargets.beginRead(readsText: false, pasteDestination: $0)
    }
    handoff.perform { [weak self] in self?.present(origin: origin, request: request) }
  }

  /// Mount the page offscreen. The paste target belongs only to a user-initiated presentation.
  func prewarm() {
    guard panel == nil, let shell else { return }
    create(shell)
  }

  private func present(
    origin: NSRunningApplication?, request: Task<WriteTargetReader.Read?, Never>?
  ) {
    guard let shell, available else { return }
    if let panel, isPresented {
      panel.makeKeyAndOrderFront(nil)
      // An already-key panel won't get another didBecomeKey notification.
      if fileSettings == .away, isKey { resumeClipboard() }
      return
    }
    prewarm()
    guard let panel, let host else { return }
    presentationID += 1
    let session = presentationID
    target = nil
    host.setState(.windowVisibility(.init(visible: true)))
    panel.setFrame(Self.summonFrame(), display: false)
    panel.setPresented(true)
    panel.level = .floating
    stage?.setWindowVisible(true, revealWarmPage: true)
    panel.makeKeyAndOrderFront(nil)
    panel.makeFirstResponder(host.webView)
    dismissal = ClipboardDismissal(panel: panel) { [weak self] destination in
      self?.hideFromOutside(session: session, destination: destination)
    }
    // Catch a copy made between the last poll and the shortcut without delaying display.
    Task { [weak history] in await history?.observe() }
    reading = Task { [weak self, weak shell, weak host] in
      let read = await request?.value
      guard !Task.isCancelled, let self, let shell, let host, self.host === host,
        isPresented, session == presentationID
      else { return }
      if let origin, !origin.isTerminated, let read, read.writable,
        read.target.pid == origin.processIdentifier
      {
        target = shell.summoner.writeTargets.record(read, after: .unread)
      }
      host.setState(.clipsTarget(.init(target: target?.app)))
    }
  }

  private func create(_ shell: ShellController) {
    let frame = Self.summonFrame()
    let panel = Self.makePanel(frame: frame)
    let host = WebViewHost(
      role: .clipboard, fragment: "clipboard",
      services: shell.services, bridge: shell.panelHost.bridge)
    host.setState(.accessibilityTrust(.init(trusted: shell.trust.isTrusted)))
    host.setState(.windowActive(.init(active: false)))
    host.setState(.windowVisibility(.init(visible: false)))
    host.setState(.clipsTarget(.init(target: nil)))
    let stage = WindowLoadingStage(host: host, window: panel, titleKey: .menuClipboard)
    panel.contentView = GlassBackground.make(content: stage.view)
    panel.setFrame(frame, display: false)
    panel.delegate = self
    self.panel = panel
    self.host = host
    self.stage = stage
    host.load()
  }

  func updateTitle() { panel?.title = ShellStrings.shared.text(.menuClipboard) }

  @objc private func screensChanged() {
    guard let panel else { return }
    let frame = ScreenRect(panel.frame)
    panel.setFrame(
      NSRect(PanelGeometry.constrain(frame, to: Screens.workArea(containing: frame))),
      display: true)
  }

  func windowDidBecomeKey(_ notification: Notification) {
    guard fileSettings != .opening else { return }
    resumeClipboard()
  }

  private func resumeClipboard() {
    if fileSettings == .away {
      fileSettings = nil
      PermissionGuide.shared.finishClipboard()
    }
    if isPresented, systemPanelDepth == 0, panel?.level != .floating { panel?.level = .floating }
    host?.setState(.windowActive(.init(active: true)))
  }

  func windowDidResignKey(_ notification: Notification) {
    handoff.cancel()
    host?.setState(.windowActive(.init(active: false)))
  }

  /// Leave the current presentation in place while System Settings comes forward.
  func openFilePrivacySettings(_ request: ClipboardFilePreviews.SettingsRequest) throws -> Bool {
    guard let shell, let panel, available, isKey, fileSettings == nil else {
      throw CancellationError()
    }
    let session = presentationID
    fileSettings = .opening
    // The bridge reply can precede AppKit's resign-key notification. Defer preview
    // retries until the user returns, even when Settings takes time to launch.
    host?.setState(.windowActive(.init(active: false)))
    PermissionGuide.shared.showClipboard(request, arbiter: shell.deviceArbiter) { [weak self] in
      guard let self, fileSettings == .away, isPresented, session == presentationID else { return }
      open()
    }
    // A click activates Atd, so opening Settings transfers focus without reordering
    // the panel. Only a keyboard summon can still have a borrowed key grab.
    if PanelKeyboard.anotherAppOwnsMenuBar { panel.returnKeyboard() }
    if shell.attachments.openPrivacySettings() {
      fileSettings = .away
      return true
    }
    fileSettings = nil
    PermissionGuide.shared.finishClipboard()
    if isKey {
      host?.setState(.windowActive(.init(active: true)))
    } else if isPresented {
      panel.takeKeyboard()
    }
    return false
  }

  func setCovered(_ covered: Bool) {
    guard isPresented else { return }
    if covered {
      if systemPanelDepth == 0 { returnFromPicker = isKey && shell?.systemPanels.isOpen == true }
      systemPanelDepth += 1
      // Assigning even the same level raises the panel above newly opened Settings.
      if panel?.level != .normal { panel?.level = .normal }
      return
    }
    guard systemPanelDepth > 0 else { return }
    systemPanelDepth -= 1
    guard systemPanelDepth == 0 else { return }
    // AppKit may leave no key window on picker dismissal. The permission guide manages its
    // own return from System Settings and a different app or window must keep its focus.
    if returnFromPicker, NSApp.isActive, NSApp.keyWindow == nil { panel?.takeKeyboard() }
    returnFromPicker = false
    if isKey { panel?.level = .floating }
  }

  private func hideFromOutside(session: Int, destination: NSRunningApplication?) {
    guard isPresented, session == presentationID, available, NSApp.modalWindow == nil,
      panel?.attachedSheet == nil, fileSettings != .opening
    else { return }
    if fileSettings != nil || systemPanelDepth > 0 {
      // During launch, key handoff can briefly activate the previous app before
      // Settings has a window. A real outside click still dismisses the panel.
      if destination != nil, PermissionGuide.shared.awaitingClipboardWindow { return }
      let app = destination ?? NSWorkspace.shared.frontmostApplication
      if app?.bundleIdentifier == SettingsWindowTracker.bundleIdentifier { return }
      // Authentication helpers can interrupt Settings without ending its visit.
      if fileSettings != nil, let app, app.activationPolicy != .regular { return }
    }
    hide()
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    dismiss()
    return false
  }

  func dismiss() {
    guard isPresented, available else { return }
    handoff.perform { [weak self] in self?.hide(returnFocus: true) }
  }

  private func hide(returnFocus: Bool = false) {
    guard let panel, isPresented else { return }
    history.icons.cancelPending()
    previews.reset()
    handoff.cancel()
    dismissal = nil
    reading?.cancel()
    reading = nil
    target = nil
    if fileSettings != nil { PermissionGuide.shared.finishClipboard() }
    systemPanelDepth = 0
    returnFromPicker = false
    fileSettings = nil
    host?.menuHover.clear()
    host?.setState(.clipsTarget(.init(target: nil)))
    host?.setState(.windowVisibility(.init(visible: false)))
    stage?.setWindowVisible(false)
    let shouldYield = returnFocus && isKey && !PanelKeyboard.anotherAppOwnsMenuBar
    // The click itself chooses the next window. Never bring up an obscured task panel.
    PanelKeyboard.suppressResidentKey {
      panel.setPresented(false)
      panel.orderOutReturningKeyboard()
    }
    if shouldYield { PanelKeyboard.handOff(excluding: panel) }
  }

  func attach(_ item: ClipboardArchive.Entry) {
    handoff.perform { [weak self] in
      guard let self, let shell, available, isKey else { return }
      hide()
      shell.showPanel()
      let binary = item.kind == .file || item.kind == .image
      shell.panelHost.send(.clipsAttach(.init(text: binary ? nil : item.text)))
      if let image = item.image {
        Task { await shell.attachments.importPastedImage(image) }
      } else if !item.files.isEmpty {
        Task { await shell.attachments.importItems(item.files, queueWhenUnavailable: false) }
      }
    }
  }

  enum Delivery {
    case copy, paste
  }

  func deliver(_ item: ClipboardArchive.Entry, mode: Delivery) async throws
    -> ClipsActionResult.Outcome
  {
    guard let shell, let panel, available, isKey else { throw CancellationError() }
    if mode != .copy {
      let session = presentationID
      await reading?.value
      guard available, isKey, session == presentationID else { throw CancellationError() }
    }
    delivering = true
    defer { delivering = false }
    if mode != .copy, let target {
      guard
        await ShortcutRelease.waitForHandoff(
          until: .now + .seconds(2),
          isValid: { self.isKey && self.panel === panel })
      else { throw CancellationError() }
      if let field = shell.summoner.writeTargets.target(target.id) {
        defer { shell.summoner.writeTargets.wrote(field) }
        let result = await TextWriter.perform(
          mode: .cursor, to: field, arbiter: shell.deviceArbiter, requireSameFocus: true,
          hidePanel: {
            guard self.isKey, shell.panelFocus.app?.processIdentifier == field.pid else {
              return false
            }
            panel.orderOutReturningKeyboard()
            return true
          },
          paste: { await item.paste(into: $0) })
        if case .ok = result {
          hide()
          return .pasted
        }
        if !panel.isVisible {
          guard shell.panelFocus.app?.processIdentifier == field.pid else {
            hide()
            throw CancellationError()
          }
          panel.makeKeyAndOrderFront(nil)
        }
        if case .notOk(let refusal) = result, refusal.reason == .interrupted {
          throw CancellationError()
        }
      }
    }
    guard await item.copy(using: shell.deviceArbiter) else { throw CocoaError(.fileWriteUnknown) }
    return mode == .paste ? .fallback : .copied
  }
}
