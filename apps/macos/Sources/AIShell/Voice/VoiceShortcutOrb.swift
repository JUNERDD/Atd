import AICore
import AppKit
import Metal
import QuartzCore
import SwiftUI

/// The shortcut lives outside WebKit. Render the compact point sphere from the composer's
/// stardust directly on the GPU via Metal so neither the display clock nor 15 Hz audio meters
/// invalidate SwiftUI view trees or tessellate CoreGraphics paths on the CPU.
struct VoiceShortcutOrb: View {
  let level: () -> Double
  let preparing: Bool
  let reduce: Bool

  var body: some View {
    let cache = VoiceOrbMetalCache.shared
    Group {
      if let pipeline = cache.pipeline {
        VoiceOrbMetalHost(
          pipeline: pipeline, level: level, preparing: preparing, reduce: reduce)
      } else {
        let tint = preparing ? Color.indigo : Color.cyan
        Circle()
          .fill(
            RadialGradient(
              colors: [tint.mix(with: .white, by: 0.5), tint.opacity(0.65), tint.opacity(0)],
              center: .center, startRadius: 0, endRadius: 14))
      }
    }
    .onAppear { cache.prepare() }
    .frame(width: IslandMetrics.controlSide, height: IslandMetrics.controlSide)
    .accessibilityHidden(true)
  }
}

private struct VoiceOrbMetalHost: NSViewRepresentable {
  let pipeline: VoiceOrbMetalPipeline
  let level: () -> Double
  let preparing: Bool
  let reduce: Bool

  func makeNSView(context: Context) -> VoiceOrbMetalView {
    VoiceOrbMetalView(
      pipeline: pipeline, levelProvider: level, preparing: preparing, reduce: reduce)
  }

  func updateNSView(_ view: VoiceOrbMetalView, context: Context) {
    view.update(levelProvider: level, preparing: preparing, reduce: reduce)
  }

  static func dismantleNSView(_ view: VoiceOrbMetalView, coordinator: ()) {
    view.detach()
  }
}

/// GPU-rendered voice orb view backed by a single CAMetalLayer and CADisplayLink.
final class VoiceOrbMetalView: NSView {
  private final class DisplayTarget: NSObject {
    weak var view: VoiceOrbMetalView?
    init(view: VoiceOrbMetalView) { self.view = view }
    @objc func tick(_ link: CADisplayLink) { view?.renderFrame(now: link.timestamp) }
  }

  private let pipeline: VoiceOrbMetalPipeline
  private let renderPass: MTLRenderPassDescriptor
  private var levelProvider: () -> Double
  private var preparing: Bool
  private var reduce: Bool
  private(set) var link: CADisplayLink?
  private(set) var observers: [NSObjectProtocol] = []
  private var elapsed = 1.6
  private var smoothedLevel = 0.0
  private var lastTick: CFTimeInterval?
  private(set) var resolvedTint = SIMD3<Float>(0.2, 0.78, 0.96)
  private var displayTint = SIMD3<Float>(0.2, 0.78, 0.96)
  private(set) var hasRenderedFrame = false

  init(
    pipeline: VoiceOrbMetalPipeline,
    levelProvider: @escaping () -> Double,
    preparing: Bool,
    reduce: Bool
  ) {
    self.pipeline = pipeline
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].loadAction = .clear
    pass.colorAttachments[0].storeAction = .store
    pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    self.renderPass = pass
    self.levelProvider = levelProvider
    self.preparing = preparing
    self.reduce = reduce
    super.init(frame: .zero)
    wantsLayer = true
    configureMetalLayer()
    resolveTint()
    displayTint = resolvedTint
  }

  required init?(coder: NSCoder) { nil }

  isolated deinit {
    stopLink()
    removeObservers()
  }

  override func makeBackingLayer() -> CALayer { CAMetalLayer() }
  override var acceptsFirstResponder: Bool { false }
  override var allowsVibrancy: Bool { false }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  private var metalLayer: CAMetalLayer? { layer as? CAMetalLayer }

  private func configureMetalLayer() {
    guard let metalLayer else { return }
    metalLayer.device = pipeline.device
    metalLayer.pixelFormat = .bgra8Unorm
    metalLayer.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
    metalLayer.isOpaque = false
    metalLayer.framebufferOnly = true
    metalLayer.presentsWithTransaction = false
    metalLayer.maximumDrawableCount = 3
  }

  func detach() {
    stopLink()
    removeObservers()
  }

  func update(levelProvider: @escaping () -> Double, preparing: Bool, reduce: Bool) {
    self.levelProvider = levelProvider
    let appearanceChanged = self.preparing != preparing
    let reduceChanged = self.reduce != reduce
    self.preparing = preparing
    self.reduce = reduce
    if appearanceChanged { resolveTint() }
    if reduceChanged || appearanceChanged {
      if reduce { hasRenderedFrame = false }
      synchronizeClock()
    }
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    resolveTint()
    if reduce {
      hasRenderedFrame = false
      renderFrame(now: CACurrentMediaTime())
    }
  }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    updateDrawableSize()
    if reduce {
      hasRenderedFrame = false
      renderFrame(now: CACurrentMediaTime())
    }
  }

  override func layout() {
    super.layout()
    updateDrawableSize()
    if !hasRenderedFrame {
      renderFrame(now: CACurrentMediaTime())
    }
  }

  override func viewDidHide() {
    super.viewDidHide()
    synchronizeClock()
  }

  override func viewDidUnhide() {
    super.viewDidUnhide()
    synchronizeClock()
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    super.viewWillMove(toWindow: newWindow)
    stopLink()
    removeObservers()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    removeObservers()
    if let window {
      let center = NotificationCenter.default
      observers.append(
        center.addObserver(
          forName: NSWindow.didChangeOcclusionStateNotification,
          object: window,
          queue: .main
        ) { [weak self] _ in
          MainActor.assumeIsolated { self?.synchronizeClock() }
        })
      observers.append(
        center.addObserver(
          forName: NSWindow.didChangeScreenNotification,
          object: window,
          queue: .main
        ) { [weak self] _ in
          MainActor.assumeIsolated {
            self?.stopLink()
            self?.updateDrawableSize()
            self?.synchronizeClock()
          }
        })
      updateDrawableSize()
    }
    synchronizeClock()
  }

  private func stopLink() {
    link?.invalidate()
    link = nil
    lastTick = nil
  }

  private func removeObservers() {
    for token in observers { NotificationCenter.default.removeObserver(token) }
    observers.removeAll()
  }

  private func resolveTint() {
    var rgb = SIMD3<Float>(0.2, 0.78, 0.96)
    effectiveAppearance.performAsCurrentDrawingAppearance {
      let color: NSColor = preparing ? .systemIndigo : .systemCyan
      if let srgb = color.usingColorSpace(.sRGB) {
        rgb = SIMD3<Float>(
          Float(srgb.redComponent), Float(srgb.greenComponent), Float(srgb.blueComponent))
      }
    }
    resolvedTint = rgb
  }

  private func updateDrawableSize() {
    guard let metalLayer, bounds.width > 0, bounds.height > 0 else { return }
    let scale = window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
    let size = CGSize(
      width: max(1, (bounds.width * scale).rounded()),
      height: max(1, (bounds.height * scale).rounded()))
    if metalLayer.contentsScale != scale { metalLayer.contentsScale = scale }
    if metalLayer.drawableSize != size { metalLayer.drawableSize = size }
  }

  private var isRenderable: Bool {
    guard let window, !isHiddenOrHasHiddenAncestor, bounds.width > 0, bounds.height > 0 else {
      return false
    }
    return window.occlusionState.contains(.visible)
  }

  private func synchronizeClock() {
    guard let window, window.occlusionState.contains(.visible), !isHiddenOrHasHiddenAncestor else {
      stopLink()
      return
    }
    if reduce {
      stopLink()
      renderFrame(now: CACurrentMediaTime())
      return
    }
    if link == nil {
      let target = DisplayTarget(view: self)
      let displayLink = displayLink(target: target, selector: #selector(DisplayTarget.tick(_:)))
      displayLink.preferredFrameRateRange = CAFrameRateRange(
        minimum: 60, maximum: 120, preferred: 120)
      displayLink.add(to: .main, forMode: .common)
      link = displayLink
    }
    if !hasRenderedFrame {
      renderFrame(now: CACurrentMediaTime())
    }
  }

  private func renderFrame(now: CFTimeInterval) {
    guard let metalLayer, isRenderable else { return }
    updateDrawableSize()
    guard let drawable = metalLayer.nextDrawable(),
      let commandBuffer = pipeline.commandQueue.makeCommandBuffer()
    else { return }

    let dt = lastTick.map { min(0.08, max(0, now - $0)) } ?? 0
    lastTick = reduce ? nil : now
    let amplitude: Double
    if reduce {
      amplitude = 0.45
      displayTint = resolvedTint
    } else {
      let raw = levelProvider()
      let target = raw.isFinite ? min(1, max(0, raw)) : 0
      if dt > 0 {
        let tau = target > smoothedLevel ? 0.035 : 0.13
        smoothedLevel = target + (smoothedLevel - target) * exp(-dt / tau)
        let tintFactor = Float(exp(-dt / 0.095))
        displayTint = resolvedTint + (displayTint - resolvedTint) * tintFactor
      } else {
        smoothedLevel = target
        displayTint = resolvedTint
      }
      amplitude = smoothedLevel
    }

    if !reduce {
      elapsed += dt * (preparing ? 1.25 : (0.85 + amplitude * 1.15))
    }

    let t = reduce ? 1.2 : elapsed
    let pitch = 0.38 + 0.29 * sin(t * 0.56)
    let rotate = 0.36 * t + 0.24 * sin(0.52 * t)
    let radius = 11.6 + amplitude * 1.5 + 0.38 * sin(t * 1.7)
    let scale = Float(metalLayer.contentsScale)

    var uniforms = VoiceOrbUniforms(
      motion: SIMD4<Float>(Float(t), Float(amplitude), Float(radius), 0),
      rotation: SIMD4<Float>(
        Float(cos(rotate)), Float(sin(rotate)), Float(cos(pitch)), Float(sin(pitch))),
      tint: SIMD4<Float>(displayTint.x, displayTint.y, displayTint.z, 0),
      viewport: SIMD4<Float>(Float(bounds.width), Float(bounds.height), scale, 0))

    renderPass.colorAttachments[0].texture = drawable.texture
    defer { renderPass.colorAttachments[0].texture = nil }
    guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: renderPass) else {
      return
    }
    encoder.setRenderPipelineState(pipeline.haloPipeline)
    encoder.setFragmentBytes(&uniforms, length: MemoryLayout<VoiceOrbUniforms>.stride, index: 1)
    encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

    encoder.setRenderPipelineState(pipeline.particlePipeline)
    encoder.setVertexBuffer(pipeline.vertexBuffer, offset: 0, index: 0)
    encoder.setVertexBytes(&uniforms, length: MemoryLayout<VoiceOrbUniforms>.stride, index: 1)
    encoder.drawPrimitives(type: .point, vertexStart: 0, vertexCount: pipeline.vertexCount)
    encoder.endEncoding()

    commandBuffer.present(drawable)
    commandBuffer.commit()
    hasRenderedFrame = true
  }
}
