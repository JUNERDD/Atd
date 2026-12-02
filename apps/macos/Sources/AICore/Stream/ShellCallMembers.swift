import Foundation

/// A failure a shell module op ends with; its message reaches the consumer as is.
extension ShellFailure: Error {
  public init(_ code: Code, _ message: String) {
    self.init(code: code, message: message)
  }
}

extension ShellCall {
  /// The call's id, which its reply and a `capability.cancel` name.
  public var id: String {
    switch self {
    case .filesPick(let call): call.id
    case .filesSave(let call): call.id
    case .filesImport(let call): call.id
    case .clipboardRead(let call): call.id
    case .clipboardWrite(let call): call.id
    case .selectionRead(let call): call.id
    case .linksOpen(let call): call.id
    }
  }

  /// Who called, as the service identified them.
  public var consumer: ShellConsumer {
    switch self {
    case .filesPick(let call): call.consumer
    case .filesSave(let call): call.consumer
    case .filesImport(let call): call.consumer
    case .clipboardRead(let call): call.consumer
    case .clipboardWrite(let call): call.consumer
    case .selectionRead(let call): call.consumer
    case .linksOpen(let call): call.consumer
    }
  }
}

extension ShellFilesImportOutput {
  /// The service's import as `files.import` answers it: resources by id, name, size and type,
  /// and each refused file by its basename and reason; never a path. Names and messages are
  /// clipped to the contract's bounds.
  public init(_ response: ResourceImportResponse) {
    self.init(
      files: response.imported.map {
        File(
          resourceId: $0.resource.id, name: String($0.resource.name.prefix(255)),
          size: $0.resource.size, mime: String($0.resource.mime.prefix(255)))
      },
      failures: response.failures.map {
        Failure(
          name: String(AttachmentRules.basename($0.path).prefix(255)),
          message: String($0.message.prefix(2000)))
      })
  }
}
