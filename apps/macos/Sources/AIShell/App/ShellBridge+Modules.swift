import AICore

/// The renderer's calls of the shell modules, served by their one implementation
/// (``ShellModules``) as Atd's own page: the clipboard reads as is, links open without a prompt,
/// and the files the user picks are imported as attachments (`files.import`).
extension ShellBridge {
  enum ModuleCall {
    case clipboardRead
    case clipboardWrite(ClipboardWriteParams)
    case linkOpen(LinkOpenParams)
    case filesPick
    case filesSave(FilesSaveParams)
  }

  static func handleModule(_ call: ModuleCall, shell: ShellController)
    async throws(BridgeError) -> JSONValue
  {
    let modules = shell.modules
    switch call {
    case .clipboardRead:
      let text = try await BridgeError.from { () throws(ShellFailure) in
        try modules.readClipboard(for: .renderer)
      }
      return try encode(ClipboardReadResult(text: text))
    case .clipboardWrite(let params):
      try await BridgeError.from { () async throws(ShellFailure) in
        try await modules.writeClipboard(params.text)
      }
      return try encode(NativeEmpty())
    case .linkOpen(let params):
      try await BridgeError.from { () async throws(ShellFailure) in
        try await modules.openLink(params.url, for: .renderer)
      }
      return try encode(NativeEmpty())
    case .filesPick:
      let response = try await unlessBusy(ResourceImportResponse.empty) {
        () async throws(ShellFailure) in try await modules.importFiles(.attachments, for: .renderer)
      }
      return try encode(FilesPickResult(response))
    case .filesSave(let params):
      guard case .success(let file) = SavedFile.validate(params) else {
        throw BridgeError(ShellStrings.shared.text(.fileSaveInvalidImage))
      }
      let saved = try await unlessBusy(false) { () async throws(ShellFailure) in
        try await modules.saveFile(file)
      }
      return try encode(FilesSaveResult(saved: saved))
    }
  }

  /// A pick or save while another panel or prompt is open answers as cancelled, as the
  /// renderer's contract states; a screen capture refused both before (``ShellBridge``).
  static func unlessBusy<Value>(
    _ cancelled: Value, _ body: () async throws(ShellFailure) -> Value
  ) async throws(BridgeError) -> Value {
    do {
      return try await body()
    } catch {
      guard error.code == .busy else { throw BridgeError(error.message) }
      return cancelled
    }
  }
}
