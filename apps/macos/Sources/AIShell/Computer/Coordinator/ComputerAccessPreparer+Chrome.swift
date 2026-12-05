import AICore
import Foundation

/// A website on the person's own Chrome (Atd for Chrome, D5–D7): the candidate is a `chrome`
/// binding on the paired Chrome the run is on, whose installation id is its `profileId`, and
/// opening it puts its start page in a background tab of that Chrome's `Atd` group. Nothing here
/// touches a managed browser.
extension ComputerAccessPreparer {
  /// How long the extension has to report the tab it opened.
  static let chromeOpenTimeout: Duration = .seconds(15)

  static let chromeDisconnected = ComputerFailure(
    .targetUnavailable,
    "No Chrome is connected to Atd through Atd for Chrome. Ask the person to open Chrome with Atd "
      + "for Chrome turned on and connected, then request access again.",
    reason: .chromeDisconnected)

  /// The paired Chrome a run's website opens in: the one whose tabs the run owns (the tab it was
  /// started from), else the only one connected. With several connected and none owned by the
  /// run, the person says which.
  func chromeLink(for runId: String) throws(ComputerFailure) -> ChromeLink {
    if let owning = links.link(owning: runId) { return owning }
    let connected = Array(links.links.values)
    guard let only = connected.first else { throw Self.chromeDisconnected }
    guard connected.count == 1 else {
      throw ComputerFailure(
        .ambiguous,
        "Several Chrome profiles are connected through Atd for Chrome and this task uses none of "
          + "them yet. Ask the person which Chrome profile to use, or to ask Atd from a tab of "
          + "that profile.")
    }
    return only
  }

  /// The `chrome` candidate for `url` on the paired Chrome of `runId`.
  func chromeCandidate(url: String, origin: String, prefix: String, runId: String)
    throws(ComputerFailure) -> SaveComputerBindingRequestWire.Content
  {
    let link = try chromeLink(for: runId)
    return .browser(
      label: String((URL(string: url)?.host ?? origin).prefix(120)),
      profileId: link.installationId, allowedOrigins: [origin], startUrl: url, urlPrefix: prefix,
      channel: .chrome)
  }

  /// Selects the requested page in a tab the run owns, opening one in the background if needed.
  /// Earlier messages carry only a binding and keep its page-rule and start-page behavior.
  func openInChrome(_ browser: TargetBindingWire.Browser, requestedUrl: String?, runId: String)
    async throws(ComputerFailure)
  {
    guard let link = links.link(browser.profileId) else { throw Self.chromeDisconnected }
    let destination = requestedUrl ?? browser.startUrl
    guard BrowserOrigins.allows(destination, origins: browser.allowedOrigins) else {
      throw ComputerFailure(.unsupported, "The requested page is outside the approved website.")
    }
    let tab: ChromeOwnedTab
    if let existing = link.accessTab(for: browser, runId: runId, requestedUrl: requestedUrl) {
      tab = existing
    } else {
      do throws(ChromeTabOpenError) {
        tab = try await link.openTab(
          url: destination, runId: runId, timeout: Self.chromeOpenTimeout)
      } catch {
        switch error {
        case .cancelled: throw ComputerFailure(.cancelled, "The task no longer owns this tab.")
        case .disconnected: throw Self.chromeDisconnected
        case .timedOut:
          throw ComputerFailure(
            .timeout,
            "Atd for Chrome did not open \(browser.label) in time; request access to it again.")
        case .refused:
          throw ComputerFailure(
            .targetUnavailable,
            "Atd for Chrome could not open \(browser.label); request access to it again.")
        }
      }
    }
    if let requestedUrl {
      try link.selectAccessTab(
        tab, for: browser.bindingId, runId: runId, requestedUrl: requestedUrl)
    }
  }
}
