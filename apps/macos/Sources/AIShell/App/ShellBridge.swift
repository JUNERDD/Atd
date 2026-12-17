import AICore
import AppKit

/// A call the shell refused or could not complete; the page's call rejects with the message.
struct BridgeError: Error, Equatable {
  let message: String
  init(_ message: String) { self.message = message }
}

/// The one dispatcher of the bridge contract (`contract.ts`): every message a page posts comes
/// here already decoded and checked (``JsMessage``). Posts act at once; a call's answer leaves
/// through the posting page's outbox as a document-scoped `result` or `error`, in order with
/// everything else the shell delivers.
final class ShellBridge {
  weak var shell: ShellController?

  func receive(_ message: JsMessage, from host: WebViewHost) {
    switch message {
    case .post(let post):
      receive(post, from: host)
    case .call(let id, let call):
      let document = host.document
      Task {
        let reply: SwiftMessage
        do throws(BridgeError) {
          reply = .result(id: id, value: try await handle(call, from: host, document: document))
        } catch {
          reply = .error(id: id, message: String(error.message.prefix(2000)))
        }
        host.reply(reply, document: document)
      }
    }
  }

  private func receive(_ post: NativePost, from host: WebViewHost) {
    switch post {
    case .voiceReady:
      Self.receiveVoiceReady(from: host, shell: shell)
    case .voiceCall(let post):
      Self.receiveVoiceCall(post, from: host, shell: shell)
    case .bridgeReady: host.pageDidBecomeReady()
    case .languageSet(let post): ShellStrings.shared.apply(appLanguage: post.language.rawValue)
    case .appearanceSet(let post): AppAppearance.shared.apply(post.appearance)
    case .glowEffectsSet(let post): GlowEffects.shared.apply(post.enabled)
    case .resultMarkdownSet(let post): ResultMarkdown.shared.apply(post.enabled)
    case .panelBackgroundSet(let post): PanelBackground.shared.apply(post)
    case .pluginThemeSet(let post): Self.setPluginTheme(post, shell: shell)
    case .screenshotPreferencesSet(let post): ScreenshotPreferences.shared.apply(post)
    case .typingSet(let post):
      shell?.summoner.writeTargets.animatesTyping = post.animation
      shell?.summoner.writeTargets.typesAnswers = post.typing
    case .windowDragRegions(let post): host.setDragRegions(post)
    case .onboardingSurface(let post): shell?.onboarding.setSurface(post, from: host)
    case .onboardingSelection(let post): shell?.setPracticeSelection(post, from: host)
    case .socketOpen(let post): host.pipe?.open(post)
    case .socketSend(let post): host.pipe?.send(post)
    case .socketClose(let post): host.pipe?.close(post)
    case .updateCheck: shell?.updater.checkForUpdates()
    case .updateInstall: shell?.updater.installNow()
    case .updateReleaseNotesShown(let post):
      guard host === shell?.panelHost else { return }
      shell?.releaseNotesShown(version: post.version)
    case .updateDismissReleaseNotes(let post): shell?.releaseNotes.dismiss(version: post.version)
    case .userAppPinDrag(let post): shell?.startPinDrag(post, from: host)
    // Only the panel's page decides which task the person is looking at.
    case .taskShown(let post):
      guard host === shell?.panelHost else { return }
      if shell?.shownComputerTaskId != post.taskId { shell?.userApps.cancelSurfaceOpens(.task) }
      shell?.notifications?.taskShown(post.taskId)
      shell?.shownComputerTaskId = post.taskId
      shell?.taskActivity.readShownConversation()
    }
  }

  private func handle(_ call: NativeCall, from host: WebViewHost, document: Int)
    async throws(BridgeError)
    -> JSONValue
  {
    guard let shell else { throw BridgeError("The app is shutting down.") }
    // A dialog opened during a capture would run modal beneath the overlays and freeze them.
    if shell.isCapturingScreenshot {
      if let busy = try Self.busyComputerAnswer(call) { return busy }
      switch call {
      case .approvalRequest:
        return try Self.encode(ApprovalRequestResult.notApproved(.init(reason: .busy)))
      case .filesPick, .filesPickFolder, .filesSave, .diagnosticsExportBundle, .artifact,
        .shareText, .appsPick, .saveLocationPick, .voiceInstall, .voiceStart, .speechSpeak,
        .voiceTransform:
        throw BridgeError("Finish the screenshot first.")
      default:
        break
      }
    }
    switch call {
    case .appStartup(let params):
      return try Self.handleWindow(.appStartup(params), from: host, shell: shell)
    case .windowShow:
      return try Self.handleWindow(.windowShow, from: host, shell: shell)
    case .windowHide:
      return try Self.handleWindow(.windowHide, from: host, shell: shell)
    case .windowSetPinned(let params):
      return try Self.handleWindow(.windowSetPinned(params), from: host, shell: shell)
    case .windowSetPlacement(let params):
      return try Self.handleWindow(.windowSetPlacement(params), from: host, shell: shell)
    case .appState:
      return try Self.handleWindow(.appState, from: host, shell: shell)
    case .appAbout:
      return try Self.handleWindow(.appAbout, from: host, shell: shell)
    case .appSetShowInDock(let params):
      return try Self.handleWindow(.appSetShowInDock(params), from: host, shell: shell)
    case .appSetOpenAtLogin(let params):
      return try Self.handleWindow(.appSetOpenAtLogin(params), from: host, shell: shell)
    case .miniPanelSetShown(let params):
      return try Self.handleWindow(.miniPanelSetShown(params), from: host, shell: shell)
    case .miniPanelSetOpenOn(let params):
      return try Self.handleWindow(.miniPanelSetOpenOn(params), from: host, shell: shell)
    case .miniPanelSetCommands(let params):
      return try Self.handleWindow(.miniPanelSetCommands(params), from: host, shell: shell)
    case .settingsOpen(let params):
      return try Self.handleWindow(.settingsOpen(params), from: host, shell: shell)
    case .settingsClose:
      return try Self.handleWindow(.settingsClose, from: host, shell: shell)
    case .onboardingOpen:
      return try Self.handleWindow(.onboardingOpen, from: host, shell: shell)
    case .onboardingSettle:
      return try Self.handleWindow(.onboardingSettle, from: host, shell: shell)
    case .onboardingClose(let params):
      return try Self.handleWindow(.onboardingClose(params), from: host, shell: shell)
    case .shortcutsSet(let params):
      let results = await shell.applyShortcuts(
        params.registrations, selectionWanted: params.selectionWanted)
      return try Self.encode(ShortcutsSetResult(results: results))
    case .shortcutsRecording(let params):
      try shell.setShortcutRecording(params, from: host, document: document)
      return try Self.encode(NativeEmpty())
    case .capture:
      return try Self.encode(await shell.captureSelection())
    case .clipboardRead:
      return try await Self.handleModule(.clipboardRead, shell: shell)
    case .screenshotCapture(let params):
      return try Self.encode(await Self.captureScreenshot(params, shell: shell))
    case .screenshotToolbarSet(let params):
      Self.setScreenshotToolbar(params, shell: shell)
      return try Self.encode(NativeEmpty())
    case .screenshotEdit(let params):
      return try Self.encode(await shell.editScreenshot(resourceId: params.resourceId))
    case .saveLocationState(let params):
      return try Self.encode(Self.saveLocationState(params, shell: shell))
    case .saveLocationSet(let params):
      return try Self.encode(Self.setSaveLocation(params, shell: shell))
    case .saveLocationPick(let params):
      return try Self.encode(await Self.pickSaveLocation(params, shell: shell))
    case .textWrite(let params):
      return try Self.encode(await shell.writeText(params))
    // The panel's write buttons follow the focus `text.writeOffer` reports only to the panel.
    case .textWriteFocused(let params):
      guard host === shell.panelHost else {
        throw BridgeError("Only the task panel can write where the focus is.")
      }
      return try Self.encode(await shell.writeFocused(params))
    case .commandProgressShow(let params):
      return try Self.handleWindow(.commandProgressShow(params), from: host, shell: shell)
    case .commandProgressHide(let params):
      return try Self.handleWindow(.commandProgressHide(params), from: host, shell: shell)
    case .clipboardWrite(let params):
      return try await Self.handleModule(.clipboardWrite(params), shell: shell)
    case .shareText(let params):
      try ShareSheet.show(text: params.text, anchor: params.anchor, in: host.webView)
      return try Self.encode(NativeEmpty())
    case .voiceCapabilities:
      return try await handleVoice(.capabilities, from: host, document: document, shell: shell)
    case .voiceInstall(let params):
      return try await handleVoice(.install(params), from: host, document: document, shell: shell)
    case .voiceStart(let params):
      return try await handleVoice(.start(params), from: host, document: document, shell: shell)
    case .voiceControl(let params):
      return try await handleVoice(.control(params), from: host, document: document, shell: shell)
    case .voiceRevoke(let params):
      return try await handleVoice(.revoke(params), from: host, document: document, shell: shell)
    case .voiceTransform(let params):
      return try await handleVoice(.transform(params), from: host, document: document, shell: shell)
    case .speechSpeak(let params):
      return try await handleVoice(.speak(params), from: host, document: document, shell: shell)
    case .speechStop:
      return try await handleVoice(.stopSpeech, from: host, document: document, shell: shell)
    case .voiceBrief(let params):
      return try await handleVoice(.brief(params), from: host, document: document, shell: shell)
    case .voiceStopBrief:
      return try await handleVoice(.stopBrief, from: host, document: document, shell: shell)
    case .voiceConfirmFrame(let params):
      return try await handleVoice(
        .confirmFrame(params), from: host, document: document, shell: shell)
    case .voiceDiscardFrame(let params):
      return try await handleVoice(
        .discardFrame(params), from: host, document: document, shell: shell)
    case .linkOpen(let params):
      return try await Self.handleModule(.linkOpen(params), shell: shell)
    case .artifact(let params):
      return try Self.encode(
        await shell.artifacts.perform(artifactId: params.artifactId, operation: params.operation))
    case .filesPick:
      return try await Self.handleModule(.filesPick, shell: shell)
    case .filesPickFolder:
      return try Self.encode(await shell.attachments.pickFolders())
    case .filesSave(let params):
      return try await Self.handleModule(.filesSave(params), shell: shell)
    case .filesOpenPrivacySettings:
      shell.attachments.openPrivacySettings()
      return try Self.encode(NativeEmpty())
    case .approvalRequest(let params):
      return try Self.encode(await shell.launchApprovals.request(params))
    case .toolbarSet(let params):
      shell.applyToolbar(SelectionToolbarSettings(params))
      return try Self.encode(NativeEmpty())
    case .commandOptionsSet(let params):
      shell.applyCommandOptions(CommandOptionsCatalog(params))
      return try Self.encode(NativeEmpty())
    // The panel's page runs a recording's and a long screenshot's asks (`recording.ask`).
    case .recordingAnswer(let params):
      return try Self.handleRecordingAnswer(params, from: host, shell: shell)
    case .captureTextProgress(let params):
      try Self.progressCaptureText(params, from: host, shell: shell)
      return try Self.encode(NativeEmpty())
    case .accessibilityRequest:
      shell.trust.openSystemSettings()
      return try Self.encode(NativeEmpty())
    case .screenRecordingRequest:
      shell.screenRecording.openSystemSettings()
      return try Self.encode(NativeEmpty())
    case .appsPick:
      return try Self.encode(await ExcludedAppPicker.pick(with: shell.systemPanels))
    case .computerListApplications:
      return try await Self.handleComputer(.listApplications, from: host, shell: shell)
    case .computerApplicationIcon(let params):
      return try await Self.handleComputer(.applicationIcon(params), from: host, shell: shell)
    case .userAppWidgetPreview(let params):
      return try await Self.handleUserApp(.widgetPreview(params), from: host, shell: shell)
    case .userAppOpen(let params):
      return try await Self.handleUserApp(.open(params), from: host, shell: shell)
    case .userAppClose(let params):
      return try await Self.handleUserApp(.close(params), from: host, shell: shell)
    case .userAppClearData(let params):
      return try await Self.handleUserApp(.clearData(params), from: host, shell: shell)
    case .userAppPin(let params):
      return try await Self.handleUserApp(.pin(params), from: host, shell: shell)
    case .userAppUnpin(let params):
      return try await Self.handleUserApp(.unpin(params), from: host, shell: shell)
    case .pluginSurfaceOpen(let params):
      return try await Self.handlePluginSurface(
        .open(params), shell: shell, from: host, document: document)
    case .pluginSurfaceCancelOpening(let params):
      return try await Self.handlePluginSurface(
        .cancelOpening(params), shell: shell, from: host, document: document)
    case .pluginSurfaceClose(let params):
      return try await Self.handlePluginSurface(
        .close(params), shell: shell, from: host, document: document)
    case .viewOpen(let params):
      try shell.openView(params)
      return try Self.encode(NativeEmpty())
    case .notificationsState:
      return try await Self.notificationsState(shell: shell)
    case .notificationsSet(let params):
      return try await Self.setNotifications(params, shell: shell)
    case .notificationsOpenSystemSettings:
      return try Self.openNotificationSettings(shell: shell)
    case .statusItemsSet(let params):
      try shell.setPluginStatusItems(params, from: host)
      return try Self.encode(NativeEmpty())
    case .computerPreviewShow(let params):
      return try await Self.handleComputer(
        .previewShow(params, document: document), from: host, shell: shell)
    case .computerPrepareBrowser(let params):
      return try await Self.handleComputer(.prepareBrowser(params), from: host, shell: shell)
    case .computerOpenProfile(let params):
      return try await Self.handleComputer(.openProfile(params), from: host, shell: shell)
    case .computerAuthorizeAutomation(let params):
      return try await Self.handleComputer(.authorizeAutomation(params), from: host, shell: shell)
    case .computerAcknowledgeUnsettled(let params):
      return try await Self.handleComputer(.acknowledgeUnsettled(params), from: host, shell: shell)
    case .computerSetTyping(let params):
      return try await Self.handleComputer(.setTyping(params), from: host, shell: shell)
    case .computerSetPointerVisible(let params):
      return try await Self.handleComputer(.setPointerVisible(params), from: host, shell: shell)
    case .computerPrepareApplication(let params):
      return try await Self.handleComputer(.prepareApplication(params), from: host, shell: shell)
    case .computerPrimeCaptureConsent:
      return try await Self.handleComputer(.primeCaptureConsent, from: host, shell: shell)
    case .computerChromeDisconnect(let params):
      return try await Self.handleComputer(.chromeDisconnect(params), from: host, shell: shell)
    case .computerChromeRefresh:
      return try await Self.handleComputer(.chromeRefresh, from: host, shell: shell)
    case .computerChromeRevealFolder:
      return try await Self.handleComputer(.chromeRevealFolder, from: host, shell: shell)
    case .computerChromeOpenExtensions:
      return try await Self.handleComputer(.chromeOpenExtensions, from: host, shell: shell)
    case .panelModalSetAvailable(let params):
      return try Self.handleWindow(.panelModalSetAvailable(params), from: host, shell: shell)
    case .diagnosticsShellReport(let params):
      return try await Self.handleDiagnostics(
        .shellReport(params), from: host, document: document, shell: shell)
    case .diagnosticsLiveProbeStart(let params):
      return try await Self.handleDiagnostics(
        .liveProbeStart(params), from: host, document: document, shell: shell)
    case .diagnosticsLiveProbeStop(let params):
      return try await Self.handleDiagnostics(
        .liveProbeStop(params), from: host, document: document, shell: shell)
    case .diagnosticsPreviewBundle(let params):
      return try await Self.handleDiagnostics(
        .previewBundle(params), from: host, document: document, shell: shell)
    case .diagnosticsExportBundle(let params):
      return try await Self.handleDiagnostics(
        .exportBundle(params), from: host, document: document, shell: shell)
    case .diagnosticsRestartService(let params):
      return try await Self.handleDiagnostics(
        .restartService(params), from: host, document: document, shell: shell)
    }
  }

  static func encode(_ value: some Encodable) throws(BridgeError) -> JSONValue {
    do {
      return try JSONValue(encoding: value)
    } catch {
      throw BridgeError("The reply could not be encoded.")
    }
  }

  static func message(_ error: any Error, _ fallback: String) -> String {
    (error as? LocalizedError)?.errorDescription ?? fallback
  }
}
