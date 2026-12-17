import AICore
import AppKit
import Foundation
import Metal
import Observation
import QuartzCore
import Synchronization
import Testing

@testable import AIShell

@MainActor
private final class TestOrbPanel: NSPanel {
  var simulatedVisible = true
  override var occlusionState: NSWindow.OcclusionState {
    simulatedVisible ? .visible : []
  }
}

@MainActor
@Suite("Voice orb Metal rendering and island updates", .serialized)
struct VoiceOrbTests {
  @Test("VoiceOrbUniforms layout matches 64-byte Metal float4x4 buffer contract")
  func uniformsLayout() {
    #expect(MemoryLayout<VoiceOrbUniforms>.stride == 64)
    #expect(MemoryLayout<VoiceOrbUniforms>.alignment == 16)
  }

  @Test(
    "Metal pipeline compiles shaders, builds unit-sphere vertex buffer, and caches asynchronously",
    .enabled(if: MTLCreateSystemDefaultDevice() != nil))
  func metalPipelineAndAsyncCache() async throws {
    let pipeline = try #require(VoiceOrbMetalPipeline.build())
    let expectedCount = (1..<18).reduce(0) { acc, ring in
      acc + Int(35 * sin(Double(ring) * .pi / 18))
    }
    #expect(pipeline.vertexCount == expectedCount)
    #expect(pipeline.vertexBuffer.length == expectedCount * MemoryLayout<SIMD4<Float>>.stride)

    let ptr = pipeline.vertexBuffer.contents().bindMemory(
      to: SIMD4<Float>.self, capacity: pipeline.vertexCount)
    for index in 0..<pipeline.vertexCount {
      let point = ptr[index]
      let radiusSq = point.x * point.x + point.y * point.y + point.z * point.z
      #expect(abs(radiusSq - 1) < 0.001)
      #expect(point.w.isFinite)
    }

    // Calling prepare() multiple times is idempotent and populates the shared cache off-main.
    VoiceOrbMetalCache.shared.prepare()
    VoiceOrbMetalCache.shared.prepare()
    try await waitUntil { VoiceOrbMetalCache.shared.pipeline != nil }
    #expect(VoiceOrbMetalCache.shared.pipeline != nil)
  }

  @Test(
    "VoiceOrbMetalView configures triple-buffered sRGB CAMetalLayer and non-interactive behavior",
    .enabled(if: MTLCreateSystemDefaultDevice() != nil))
  func metalViewLayerConfiguration() throws {
    let pipeline = try #require(VoiceOrbMetalPipeline.build())
    let view = VoiceOrbMetalView(
      pipeline: pipeline, levelProvider: { 0.5 }, preparing: true, reduce: false)

    #expect(view.wantsLayer)
    #expect(!view.acceptsFirstResponder)
    #expect(!view.allowsVibrancy)
    #expect(view.hitTest(.zero) == nil)
    #expect(view.link == nil)
    #expect(view.observers.isEmpty)

    let metalLayer = try #require(view.layer as? CAMetalLayer)
    #expect(metalLayer.device === pipeline.device)
    #expect(metalLayer.pixelFormat == .bgra8Unorm)
    #expect(metalLayer.colorspace?.name == CGColorSpace.sRGB)
    #expect(!metalLayer.isOpaque)
    #expect(metalLayer.framebufferOnly)
    #expect(!metalLayer.presentsWithTransaction)
    #expect(metalLayer.maximumDrawableCount == 3)
  }

  @Test(
    "VoiceOrbMetalView manages CADisplayLink across hide, reduce-motion, screen change, and detach",
    .enabled(if: MTLCreateSystemDefaultDevice() != nil && !NSScreen.screens.isEmpty))
  func metalViewDisplayLinkLifecycle() async throws {
    _ = NSApplication.shared
    let pipeline = try #require(VoiceOrbMetalPipeline.build())
    let window = TestOrbPanel(
      contentRect: NSRect(x: 80, y: 80, width: 64, height: 64),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false)
    window.hidesOnDeactivate = false
    window.level = .statusBar
    window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    window.isReleasedWhenClosed = false
    defer { window.orderOut(nil) }

    var level = 0.4
    let view = VoiceOrbMetalView(
      pipeline: pipeline, levelProvider: { level }, preparing: true, reduce: false)
    view.frame = NSRect(x: 0, y: 0, width: 28, height: 28)
    window.contentView?.addSubview(view)
    window.orderFrontRegardless()
    view.layoutSubtreeIfNeeded()

    // Attached to a visible window: observers installed, display link active at ProMotion rate, drawable sized.
    #expect(view.observers.count == 2)
    let activeLink = try #require(view.link)
    #expect(activeLink.preferredFrameRateRange.maximum >= 120)
    #expect(view.hasRenderedFrame)
    let metalLayer = try #require(view.layer as? CAMetalLayer)
    #expect(metalLayer.drawableSize.width >= 28)
    #expect(metalLayer.drawableSize.height >= 28)

    // Occluding the window stops the display link; becoming visible again resumes it.
    window.simulatedVisible = false
    NotificationCenter.default.post(
      name: NSWindow.didChangeOcclusionStateNotification, object: window)
    #expect(view.link == nil)
    window.simulatedVisible = true
    NotificationCenter.default.post(
      name: NSWindow.didChangeOcclusionStateNotification, object: window)
    #expect(view.link != nil)

    // Hiding stops the display link; unhiding resumes it.
    view.isHidden = true
    #expect(view.link == nil)
    view.isHidden = false
    #expect(view.link != nil)

    // Switching preparing -> false updates resolved tint (indigo -> cyan).
    let preparingTint = view.resolvedTint
    level = .nan
    view.update(levelProvider: { level }, preparing: false, reduce: false)
    #expect(view.resolvedTint != preparingTint)
    #expect(view.link != nil)

    // Screen change notification tears down and recreates the display link cleanly.
    let linkBeforeScreenChange = view.link
    NotificationCenter.default.post(name: NSWindow.didChangeScreenNotification, object: window)
    try await Task.sleep(for: .milliseconds(20))
    #expect(view.link != nil)
    #expect(view.link !== linkBeforeScreenChange)

    // Enabling reduce motion stops the display link and renders a static frame.
    view.update(levelProvider: { 0.8 }, preparing: false, reduce: true)
    #expect(view.link == nil)
    #expect(view.hasRenderedFrame)

    // Disabling reduce motion restarts the display link.
    view.update(levelProvider: { 0.2 }, preparing: false, reduce: false)
    #expect(view.link != nil)

    // detach() and removal from window tear down display link and observers with no leaks.
    view.detach()
    #expect(view.link == nil)
    #expect(view.observers.isEmpty)
    view.removeFromSuperview()
    #expect(view.link == nil)
    #expect(view.observers.isEmpty)
  }

  @Test("VoiceIsland.update maps awaitingResult+ready to waiting and guards @Observable writes")
  func voiceIslandUpdateGuardsAndAwaitingResult() throws {
    let tempDir = FileManager.default.temporaryDirectory
      .appending(path: "atd-voice-orb-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let suiteName = "com.junerdd.ai.tests.voice-orb.\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }

    let dataDir = tempDir.appending(path: "AgentServiceDev", directoryHint: .isDirectory)
    let services = ShellServices.development(
      environment: ["AI_AGENT_DATA_DIR": dataDir.path(percentEncoded: false)], home: tempDir)
    let shell = ShellController(services: services, defaults: defaults)
    defer { shell.tearDownForTesting() }

    let island = shell.voice.island
    let session = VoiceSession(
      owner: shell.voice,
      target: .command(key: "cmd-1", command: "Ask", shortcut: "sc-1", revision: nil),
      host: shell.panelHost)
    let otherSession = VoiceSession(
      owner: shell.voice,
      target: .command(key: "cmd-2", command: "Other", shortcut: "sc-2", revision: nil),
      host: shell.panelHost)

    island.session = session
    session.phase = .ready
    session.awaitingResult = true
    island.update(session, level: 0.6)
    #expect(island.phase == .waiting)
    #expect(island.level == 0.6)
    #expect(island.currentLevel == 0.6)

    // Repeated 15 Hz level ticks must NOT trigger @Observable invalidations on unrelated fields.
    let unrelatedInvalidated = Mutex(false)
    withObservationTracking {
      _ = island.phase
      _ = island.muted
      _ = island.playbackFailed
      _ = island.manual
      _ = island.sharing
      _ = island.shareArea
      _ = island.preview
    } onChange: {
      unrelatedInvalidated.withLock { $0 = true }
    }

    island.update(session, level: 0.42)
    island.update(session, level: 0.85)
    #expect(!unrelatedInvalidated.withLock { $0 })
    #expect(island.currentLevel == 0.85)
    #expect(island.level == 0.85)

    // Identical level writes must not invalidate `level` either.
    let levelInvalidated = Mutex(false)
    withObservationTracking {
      _ = island.level
    } onChange: {
      levelInvalidated.withLock { $0 = true }
    }
    island.update(session, level: 0.85)
    #expect(!levelInvalidated.withLock { $0 })

    // Changing level does invalidate `level`.
    island.update(session, level: 0.25)
    #expect(levelInvalidated.withLock { $0 })

    // Stale session updates are ignored completely.
    island.update(otherSession, preview: "stale", level: 0.99)
    #expect(island.preview.isEmpty)
    #expect(island.currentLevel == 0.25)

    // awaitingResult only remaps `.ready` -> `.waiting`; `.speaking` stays `.speaking`.
    session.phase = .speaking
    session.awaitingResult = true
    island.update(session)
    #expect(island.phase == .speaking)
    #expect(island.level == 0)
    #expect(island.currentLevel == 0)

    // Clearing awaitingResult when phase is `.ready` returns to `.ready`.
    session.phase = .ready
    session.awaitingResult = false
    island.update(session)
    #expect(island.phase == .ready)
  }

  @Test("VoiceAudioDriver runs authorization/teardown off-main and cachedInterruption never blocks")
  func voiceAudioDriverOffMainSafety() async {
    let driver = VoiceAudioDriver()
    #expect(!driver.isRunning)
    #expect(driver.boundDevice == nil)
    #expect(driver.cachedInterruption(requireRunning: true) == nil)

    // cachedInterruption and teardown must be instant lock-only / async-dispatch calls on MainActor.
    let start = ContinuousClock.now
    for _ in 0..<200 {
      _ = driver.cachedInterruption(requireRunning: true)
    }
    driver.detachTap(keepingOutput: false)
    driver.teardown()
    let elapsed = start.duration(to: .now)
    #expect(elapsed < .milliseconds(50))

    // Unbound driver rejects startCapture cleanly without touching CoreAudio on MainActor.
    let stream = AsyncThrowingStream<VoiceSamples, any Error>.makeStream()
    defer { stream.continuation.finish() }
    var threw = false
    do {
      _ = try await driver.startCapture(
        rate: 16000, call: false, speechMode: false, analyzerFormat: nil,
        continuation: stream.continuation)
    } catch {
      threw = true
    }
    #expect(threw)
    #expect(!driver.isRunning)
  }

  private func waitUntil(
    timeout: Duration = .seconds(5),
    _ condition: () -> Bool
  ) async throws {
    let deadline = ContinuousClock.now + timeout
    while !condition(), ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(10))
    }
  }
}
