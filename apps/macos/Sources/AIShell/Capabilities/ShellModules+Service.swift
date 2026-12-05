import AICore
import AIRelay
import Foundation

/// The control stream's end of the shell modules: the calls of tasks and plugins, which the
/// service checked against each op's schema and authorized for their consumer before forwarding
/// them (`capabilities-shell-wire.ts`). Each answer is the op's answer schema, which the service
/// checks again.
extension ShellModules: ShellModuleServing {
  var declaredModules: [ShellModuleId: [ShellOpId]] { ShellModulesContract.modules }

  func serve(_ call: ShellCall) async -> Result<JSONValue, ShellFailure> {
    do throws(ShellFailure) {
      return .success(try await answer(call))
    } catch {
      return .failure(error)
    }
  }

  private func answer(_ call: ShellCall) async throws(ShellFailure) -> JSONValue {
    let caller = ShellCaller.service(call.consumer)
    switch call {
    case .filesPick(let value):
      let files = try await pickFiles(value.input, for: caller)
      return try Self.json(ShellFilesPickOutput(files: files))
    case .filesImport(let value):
      let response = try await importFiles(value.input, for: caller)
      return try Self.json(ShellFilesImportOutput(response))
    case .filesSave(let value):
      guard
        let file = SavedFile.bytes(
          suggestedName: value.input.suggestedName, base64: value.input.bytesBase64,
          maxBytes: ShellModulesContract.maxSaveBytes)
      else { throw ShellFailure(.badRequest, "The file content is not base64 of at most 8 MB.") }
      return try Self.json(ShellFilesSaveOutput(saved: try await saveFile(file)))
    case .clipboardRead:
      return try Self.json(ShellPlainText(text: try readClipboard(for: caller)))
    case .clipboardWrite(let value):
      try await writeClipboard(value.input.text)
      return try Self.json(ShellEmpty())
    case .selectionRead:
      return try Self.json(ShellPlainText(text: try await readSelection(for: caller)))
    case .linksOpen(let value):
      try await openLink(value.input.url, for: caller)
      return try Self.json(ShellEmpty())
    }
  }

  private static func json(_ value: some Encodable) throws(ShellFailure) -> JSONValue {
    do {
      return try JSONValue(encoding: value)
    } catch {
      throw ShellFailure(.failed, "The answer could not be encoded.")
    }
  }
}
