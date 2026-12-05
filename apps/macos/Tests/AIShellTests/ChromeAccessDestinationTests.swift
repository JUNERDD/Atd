import AIChromeChannelKit
import AICore
import Foundation
import Testing

@testable import AIShell

@MainActor
@Suite("Chrome site access opens and resolves the requested task tab")
struct ChromeAccessDestinationTests {
  private let origin = "https://example.com"

  /// The host's real access operation and target engine, with a paired extension that reports
  /// ownership and document URLs. No browser or worker process is needed to resolve target refs.
  @MainActor
  private final class Chrome {
    let links = ChromeLinks()
    var opened: [String] = []
    lazy var link: ChromeLink = ChromeLink(
      installationId: "fixture", generation: 3, browserPid: 1, chromeVersion: "100",
      fileAccess: false, label: "Chrome"
    ) { [unowned self] frame in
      guard case .tabOpen(let request, let run, let url) = frame else { return }
      self.opened.append(url)
      let id = 100 + self.opened.count
      self.report(id, run: run, url: url)
      self.link.apply(.tabOpened(requestId: request, tabId: id, targetId: "page-\(id)"))
    }
    let preparer: ComputerAccessPreparer
    let engine: ChromeBrowserEngine

    init() async throws {
      let temp = FileManager.default.temporaryDirectory
      let profiles = ManagedBrowserProfiles(dataDirectory: temp)
      preparer = ComputerAccessPreparer(
        profiles: profiles, chromes: ManagedChromes(profiles: profiles), links: links)
      // start() checks file availability only. A worker would start on the first observation.
      let executable = URL(filePath: "/usr/bin/true")
      let binaries = EngineBinaries(
        node: executable,
        addons: AddonInstalls(
          entries: ["computer-browser": ["worker": executable]], refused: [:]))
      engine = ChromeBrowserEngine(
        links: links,
        workers: BrowserWorkerPool(binaries: binaries, logDirectory: temp, uploadRoot: temp),
        binaries: binaries, uploadRoot: temp)
      links.add(link)
      try await engine.start()
    }

    func report(_ id: Int, run: String, url: String, active: Bool = false) {
      link.apply(
        .tabState(
          .init(
            tabId: id, runId: run, targetId: "page-\(id)", url: url, title: "",
            active: active, focused: active, lastInputAt: nil)))
    }

    func hand(_ id: Int, run: String, url: String) {
      link.hand(tabId: id, runId: run)
      link.apply(.tabHanded(runId: run, tabId: id, targetId: "page-\(id)"))
      report(id, run: run, url: url, active: true)
    }

    func page(_ binding: TargetBindingWire, run: String) async throws -> String? {
      let ref = try await engine.resolve(
        binding, generation: 1,
        context: .init(runId: run, unattended: false, deadline: .now + .seconds(2)))
      return ref.browser?.pageId
    }
  }

  private func access(_ url: String?) throws -> OpenComputerAccessWire {
    let binding: [String: Any] = [
      "kind": "browser", "channel": "chrome", "bindingId": "site", "revision": 1,
      "hash": String(repeating: "0", count: 64), "profileId": "fixture", "label": "Example",
      "allowedOrigins": [origin], "pageRule": ["urlPrefix": origin + "/"],
      "startUrl": origin + "/extension",
    ]
    var op: [String: Any] = ["kind": "openAccess", "binding": binding, "persistent": true]
    op["requestedUrl"] = url
    return try JSONDecoder().decode(
      OpenComputerAccessWire.self, from: JSONSerialization.data(withJSONObject: op))
  }

  @Test("A saved site opens the requested path, query and fragment and keeps the chosen tab")
  func requestedPage() async throws {
    let chrome = try await Chrome()
    defer { chrome.links.remove(chrome.link) }
    let url = origin + "/app?tab=1#entry"
    let request = try access(url)
    chrome.hand(7, run: "a", url: origin + "/extension")
    chrome.hand(8, run: "b", url: url)
    _ = try await chrome.preparer.open(request, runId: "a")
    #expect(chrome.opened == [url])
    #expect(try await chrome.page(request.binding, run: "a") == "page-101")
    #expect(try await chrome.page(request.binding, run: "b") == "page-8")

    chrome.report(101, run: "a", url: origin + "/signed-in")
    _ = try await chrome.preparer.open(request, runId: "a")
    #expect(chrome.opened == [url])
    #expect(try await chrome.page(request.binding, run: "a") == "page-101")

    let changedQuery = origin + "/app?tab=2#entry"
    let changedFragment = origin + "/app?tab=2#other"
    for destination in [changedQuery, changedFragment] {
      _ = try await chrome.preparer.open(access(destination), runId: "a")
    }
    #expect(chrome.opened == [url, changedQuery, changedFragment])
    #expect(try await chrome.page(request.binding, run: "a") == "page-103")
    _ = try await chrome.preparer.open(access(changedQuery), runId: "a")
    #expect(chrome.opened.count == 3)
    #expect(try await chrome.page(request.binding, run: "a") == "page-102")

    chrome.link.apply(.tabReleased(tabId: 102, reason: .closed))
    await #expect(throws: ComputerFailure.self) {
      _ = try await chrome.page(request.binding, run: "a")
    }
    chrome.link.endRun("a")
    #expect(try await chrome.page(request.binding, run: "b") == "page-8")
  }

  @Test("A handed tab, earlier open messages, and origin checks retain their scopes")
  func handedAndLegacyAccess() async throws {
    let chrome = try await Chrome()
    defer { chrome.links.remove(chrome.link) }
    let legacy = try access(nil)
    chrome.hand(7, run: "a", url: origin + "/")
    chrome.link.isTied = { $0 == "a" }
    chrome.report(7, run: "a", url: origin + "/")
    chrome.report(8, run: "a", url: origin + "/", active: true)
    _ = try await chrome.preparer.open(legacy, runId: "a")
    _ = try await chrome.preparer.open(access("https://EXAMPLE.com:443"), runId: "a")
    #expect(try await chrome.page(legacy.binding, run: "a") == "page-7")
    #expect(chrome.opened.isEmpty)
    await #expect(throws: ComputerFailure.self) {
      _ = try await chrome.preparer.open(access("https://other.example/page"), runId: "a")
    }
    #expect(chrome.opened.isEmpty)
    _ = try await chrome.preparer.open(legacy, runId: "b")
    #expect(chrome.opened == [origin + "/extension"])
    chrome.report(7, run: "a", url: "https://other.example/page")
    await #expect(throws: ComputerFailure.self) {
      _ = try await chrome.page(legacy.binding, run: "a")
    }
  }

  @Test("A late opening acknowledgement cannot restore a finished run's tab")
  func finishedDuringOpen() async throws {
    let frames = AsyncStream<ChromeOutboundFrame>.makeStream()
    let link = ChromeLink(
      installationId: "fixture", generation: 1, browserPid: 1, chromeVersion: "100",
      fileAccess: false, label: "Chrome"
    ) { frames.continuation.yield($0) }
    let opening = Task {
      try await link.openTab(url: origin + "/app", runId: "ended", timeout: .seconds(2))
    }
    var sent = frames.stream.makeAsyncIterator()
    guard case .tabOpen(let request, _, _) = await sent.next() else {
      Issue.record("The host should have requested a tab.")
      return
    }
    link.endRun("ended")
    link.apply(.tabOpened(requestId: request, tabId: 1, targetId: "late"))
    await #expect(throws: ChromeTabOpenError.cancelled) { _ = try await opening.value }
    #expect(link.tabs(of: "ended").isEmpty)
  }

  @Test("The initial Chrome observation waits for the selected tab to attach to the worker")
  func firstObservationWaitsForItsTab() async throws {
    let chrome = try await Chrome()
    defer { chrome.links.remove(chrome.link) }
    let url = origin + "/app?scope=needed#tab"
    let request = try access(url)
    chrome.hand(5, run: "other", url: url)
    _ = try await chrome.preparer.open(request, runId: "fixture")
    let pageId = try #require(try await chrome.page(request.binding, run: "fixture"))
    let context = EngineObserveContext(
      operationId: "observe", deadline: .now + .seconds(3), isStopping: { false },
      phases: OperationPhases())
    func page(_ id: String) throws -> BrowserWorkerReply.Page {
      let data = try JSONSerialization.data(withJSONObject: [
        "pageId": id, "url": url, "title": "Page",
      ])
      return try JSONDecoder().decode(BrowserWorkerReply.Page.self, from: data)
    }
    let other = try page("page-5")
    let selected = try page(pageId)
    var reads = 0
    let result = try await BrowserPageDriver.awaitChromePage(pageId, in: [other], context: context)
    {
      reads += 1
      return [other, selected]
    }
    #expect(reads == 1)
    #expect(result.contains(selected))
    let refused = ComputerFailure(.targetChanged, "The person's tab was released.")
    await #expect(throws: refused) {
      _ = try await BrowserPageDriver.awaitChromePage(pageId, in: [other], context: context) {
        () async throws(ComputerFailure) in throw refused
      }
    }
  }
}
