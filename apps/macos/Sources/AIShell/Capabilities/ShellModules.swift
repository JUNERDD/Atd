import AICore
import AppKit
import UniformTypeIdentifiers

/// Who a shell module call serves: the renderer's page and user app windows call through their
/// own bridges; tasks and plugins through the service, which names them (``ShellConsumer``).
enum ShellCaller {
  case renderer
  case userApp(UserAppHost)
  case service(ShellConsumer)
}

/// The one implementation of each shell module op (`files`, `clipboard`, `selection`, `links`;
/// `capabilities-shell-modules.ts`), whoever calls: ``ShellBridge`` for the renderer,
/// ``UserAppBridge`` for user apps, and the control stream for tasks and plugins, whose calls the
/// service validated and authorized first (``serve(_:)``). The host's rules live here once:
/// - a panel or prompt never opens during a screen capture, and one opens at a time
///   (``present(_:)``); either refusal is `busy`;
/// - a task reads the clipboard or the selection only while the panel is visible, so text from
///   the user's apps reaches an agent only while they look at Atd;
/// - a link opens without a prompt only for the renderer, whose page is Atd's own; the prompt
///   names whoever else asks.
/// Cancelling the calling task (a call that ended) closes its panel or prompt unanswered.
final class ShellModules {
  private let systemPanels: SystemPanels
  private let confirmations: ConfirmationPrompter
  private let arbiter: DeviceArbiter
  private let attachments: AttachmentImporter
  private let panelVisible: () -> Bool
  private let isCapturing: () -> Bool

  init(
    systemPanels: SystemPanels, confirmations: ConfirmationPrompter, arbiter: DeviceArbiter,
    attachments: AttachmentImporter, panelVisible: @escaping () -> Bool,
    isCapturing: @escaping () -> Bool
  ) {
    self.systemPanels = systemPanels
    self.confirmations = confirmations
    self.arbiter = arbiter
    self.attachments = attachments
    self.panelVisible = panelVisible
    self.isCapturing = isCapturing
  }

  /// Runs `body`, which presents a panel or a prompt: not during a screen capture, whose overlays
  /// it would open beneath, and not while another panel or prompt is open.
  private func present<Value>(_ body: () async -> Value) async throws(ShellFailure) -> Value {
    guard !isCapturing() else { throw ShellFailure(.busy, "Finish the screenshot first.") }
    guard !systemPanels.isOpen, !confirmations.isShowing else {
      throw ShellFailure(.busy, "Another dialog is open; try again once it is closed.")
    }
    return await body()
  }

  // MARK: Files

  /// `files.import`: the files the user picks, imported by path through the service as shared
  /// attachments, each stored or refused with its reason; empty when the user cancelled. Choosing
  /// more files than one import takes imports none and fails with the limit.
  func importFiles(_ input: ShellFilesPickInput, for caller: ShellCaller)
    async throws(ShellFailure) -> ResourceImportResponse
  {
    let urls = try await chooseFiles(input, for: caller)
    guard !urls.isEmpty else { return .empty }
    let limit = ShellModulesContract.maxPickFiles
    guard urls.count <= limit else {
      throw ShellFailure(.badRequest, ShellStrings.shared.text(.filePickLimit, count: limit))
    }
    do {
      return try await attachments.importPaths(urls)
    } catch {
      throw ShellFailure(.failed, error.message)
    }
  }

  /// `files.pick`: the chosen files' names and bytes; empty when the user cancelled. Paths never
  /// leave the shell. A user app reads each file up to its bridge's limit; anyone else reads at
  /// most ``ShellModulesContract/maxPickBytes`` together, so the answer fits a plugin runtime's
  /// message.
  func pickFiles(_ input: ShellFilesPickInput, for caller: ShellCaller)
    async throws(ShellFailure) -> [ShellFilesPickOutput.File]
  {
    let chosen = try await chooseFiles(input, for: caller)
    let urls = Array(chosen.prefix(ShellModulesContract.maxPickFiles))
    let isUserApp = if case .userApp = caller { true } else { false }
    do {
      return try await Self.read(
        urls, eachFile: isUserApp ? UserAppBridgeContract.maxFileBytes : nil,
        together: isUserApp ? nil : ShellModulesContract.maxPickBytes)
    } catch {
      let code: ShellFailure.Code =
        (error as? CocoaError)?.code == .fileReadTooLarge ? .payloadTooLarge : .failed
      throw ShellFailure(
        code,
        isUserApp
          ? ShellStrings.shared.text(.userAppFilesTooLarge)
          : "The chosen files are larger than 3 MB together or cannot be read.")
    }
  }

  @concurrent
  private static func read(_ urls: [URL], eachFile: Int?, together: Int?) async throws
    -> [ShellFilesPickOutput.File]
  {
    var total = 0
    return try urls.map { url in
      let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      guard size <= eachFile ?? .max, total + size <= together ?? .max else {
        throw CocoaError(.fileReadTooLarge)
      }
      let bytes = try Data(contentsOf: url, options: .mappedIfSafe)
      total += bytes.count
      guard bytes.count <= eachFile ?? .max, total <= together ?? .max else {
        throw CocoaError(.fileReadTooLarge)
      }
      return .init(name: url.lastPathComponent, bytesBase64: bytes.base64EncodedString())
    }
  }

  /// The open panel for `files.pick` and `files.import`, titled for the caller; no files when
  /// the user cancelled. Without `types` it offers regular files (`public.data`): packages,
  /// which neither a read nor the service's import takes, are left out.
  private func chooseFiles(_ input: ShellFilesPickInput, for caller: ShellCaller)
    async throws(ShellFailure) -> [URL]
  {
    let types = try Self.contentTypes(input.types ?? [])
    // A task's files are the user's attachments, as the renderer's are; an app or a plugin is
    // named, since its files leave the panel's conversation.
    let strings = ShellStrings.shared
    let message =
      (caller.isTask ? nil : requester(caller)).map { strings.text(.userAppFilesPickTitle, $0) }
      ?? strings.text(.filePickTitle)
    let panels = systemPanels
    let urls = try await present {
      await panels.chooseFiles(
        types: types.isEmpty ? [.data] : types, multiple: input.multiple ?? false,
        message: message)
    }
    return urls ?? []
  }

  /// `types`: filename extensions without the dot, or Uniform Type Identifiers. The contract's
  /// per-item pattern is checked here too, since a user app's generated decoding checks only
  /// the list.
  private static func contentTypes(_ values: [String]) throws(ShellFailure) -> [UTType] {
    try values.map { value throws(ShellFailure) in
      let allowed = value.utf8.allSatisfy { byte in
        (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte)
          || (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(byte)
          || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte) || ".+-".utf8.contains(byte)
      }
      guard allowed, (1...128).contains(value.utf8.count),
        let type = value.contains(".") ? UTType(value) : UTType(filenameExtension: value)
      else { throw ShellFailure(.badRequest, "Unknown file type \(value).") }
      return type
    }
  }

  /// `files.save`: the bytes where the user chooses, quarantined like any download. False when
  /// the user cancelled.
  func saveFile(_ file: SavedFile) async throws(ShellFailure) -> Bool {
    let panels = systemPanels
    let chosen = try await present {
      await panels.chooseSaveLocation(
        suggestedName: file.suggestedName, contentType: file.isPNG ? .png : nil)
    }
    guard let url = chosen else { return false }
    do {
      try DownloadQuarantine.app.write(file.bytes, to: url)
      return true
    } catch {
      throw ShellFailure(.failed, ShellStrings.shared.text(.fileSaveFailed))
    }
  }

  // MARK: Clipboard and selection

  /// `clipboard.read`: the renderer reads the text as is; a task and a plugin get the capture
  /// rules' answer (no text and over-long text fail), a task only while the panel is visible.
  func readClipboard(for caller: ShellCaller) throws(ShellFailure) -> String {
    let text = NSPasteboard.general.string(forType: .string)
    guard case .service = caller else { return text ?? "" }
    let visible = !caller.isTask || panelVisible()
    return try Self.captured(
      TextCapture.clipboard(visible ? text : nil, at: .now, panelVisible: visible))
  }

  func writeClipboard(_ text: String) async throws(ShellFailure) {
    // A paste or copy transaction in progress would put back the user's items over it.
    guard await arbiter.copyToClipboard(text) else {
      throw ShellFailure(.failed, "The clipboard is in use; try again.")
    }
  }

  /// `selection.read`: a live read through Accessibility, not the summon stash; a simulated ⌘C
  /// (``CopySelection``) answers only a summon, when the user has just pointed at the app.
  func readSelection(for caller: ShellCaller) async throws(ShellFailure) -> String {
    let visible = !caller.isTask || panelVisible()
    let trusted = SelectionReader.isTrusted
    let text =
      visible && trusted
      ? await SelectionReader.readBounded(
        frontmostPID: NSWorkspace.shared.frontmostApplication?.processIdentifier
      ).text : nil
    return try Self.captured(
      TextCapture.liveSelection(text, at: .now, panelVisible: visible, readable: trusted))
  }

  private static func captured(_ capture: Result<CapturedText, CaptureFailure>)
    throws(ShellFailure) -> String
  {
    switch capture {
    case .success(let captured): return captured.text
    case .failure(let failure):
      let code: ShellFailure.Code =
        switch failure {
        case .clipboardPanelHidden, .selectionPanelHidden: .capabilityDenied
        case .clipboardTooLong, .selectionTooLong, .liveSelectionTooLong: .payloadTooLarge
        default: .failed
        }
      throw ShellFailure(code, failure.message)
    }
  }

  // MARK: Links

  /// `links.open`: a web link in the default browser, at once for the renderer and after the
  /// user confirms it for anyone else. False when they declined.
  @discardableResult
  func openLink(_ value: String, for caller: ShellCaller) async throws(ShellFailure) -> Bool {
    guard let url = ExternalLink.openable(value) else {
      throw ShellFailure(.badRequest, "Only web links can be opened.")
    }
    if let requester = requester(caller) {
      let strings = ShellStrings.shared
      let prompt = ConfirmationPrompt(
        title: strings.text(.userAppLinkTitle),
        message: strings.catalog(.userAppLinkMessage, requester, url.absoluteString),
        buttons: [
          .init(title: strings.text(.userAppLinkOpen), choice: true, isDefault: true),
          .init(title: strings.text(.cancel), choice: false, isCancel: true),
        ])
      let confirmations = confirmations
      guard try await present({ await confirmations.ask(prompt) }) == true else { return false }
    }
    guard NSWorkspace.shared.open(url) else {
      throw ShellFailure(.failed, "The link could not be opened.")
    }
    return true
  }

  /// Who a prompt or panel names as asking; nil for Atd's own renderer.
  private func requester(_ caller: ShellCaller) -> String? {
    switch caller {
    case .renderer, .service(.renderer): nil
    case .userApp(let host): host.runtime.name
    case .service(.task): ShellStrings.shared.text(.shellModulesTaskRequester)
    case .service(.pluginRuntime(let plugin)): plugin.pluginId
    case .service(.pluginSurface(let plugin)): plugin.pluginId
    }
  }
}

extension ShellFilesPickInput {
  /// The renderer's attachments: regular files, several at once.
  static let attachments = ShellFilesPickInput(types: nil, multiple: true)
}

extension ShellCaller {
  var isTask: Bool {
    if case .service(.task) = self { true } else { false }
  }
}

extension BridgeError {
  /// Runs a shell module op for a page's bridge; its failure becomes the call's error.
  @discardableResult
  static func from<Value>(_ body: () async throws(ShellFailure) -> Value)
    async throws(BridgeError) -> Value
  {
    do {
      return try await body()
    } catch {
      throw BridgeError(error.message)
    }
  }
}
