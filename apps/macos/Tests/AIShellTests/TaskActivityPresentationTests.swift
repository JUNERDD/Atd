import AICore
import Foundation
import Testing

@testable import AIShell

@Suite("Cross-platform task activity presentation")
@MainActor
struct TaskActivityPresentationTests {
  @Test(arguments: [
    "/Applications/Example.app", #"C:\Apps\Example.exe"#, #"\\server\apps\Example.exe"#,
    "//server/apps/Example.exe",
  ])
  func showsTheRecordedNameAndLooksUpOnlyLocalBundleArtwork(path: String) throws {
    let target = ComputerActivityTargetWire.native(
      .init(
        bindingId: nil, label: "Example", appName: "Example", bundleId: "org.example.app",
        appPath: path))
    let wire = try JSONDecoder().decode(
      ComputerActivityTargetWire.self, from: JSONEncoder().encode(target))
    let computer = ComputerActivityWire(
      operation: .init(
        toolCallId: "call", op: .observe, inFlight: false, stepKind: nil,
        summary: "Observed"),
      target: wire, problem: nil)
    let run = TaskActivityRunWire(
      taskId: "task", runId: "run", title: "Example task", source: .conversation, provider: "local",
      status: .completed, startedAt: "2026-12-07T00:00:00Z", updatedAt: "2026-12-07T00:01:00Z",
      terminalAt: nil, requests: [], step: nil, reply: nil, computer: computer)
    let item = TaskActivityPresentation.item(
      run, phase: .completed, canShowPreview: false, hostLocked: false)
    let application = try #require(item.computer)
    #expect(application.name == "Example")
    #expect(application.kind == .application)
    let isLocal = path == "/Applications/Example.app"
    #expect(application.appPath == (isLocal ? path : nil))
    #expect(application.bundleID == (isLocal ? "org.example.app" : nil))
  }
}
