import Foundation
import Metal
import Observation

nonisolated struct VoiceOrbUniforms {
  /// (time, level, radius, reserved)
  var motion: SIMD4<Float>
  /// (cosRotate, sinRotate, cosPitch, sinPitch)
  var rotation: SIMD4<Float>
  /// (tintR, tintG, tintB, reserved)
  var tint: SIMD4<Float>
  /// (widthPt, heightPt, backingScale, reserved)
  var viewport: SIMD4<Float>
}

/// Main-actor cache that compiles the Metal shaders and pipelines asynchronously off the main
/// thread on first use so the island's entrance spring never stalls waiting on MTLCompilerService.
@Observable final class VoiceOrbMetalCache {
  static let shared = VoiceOrbMetalCache()
  private(set) var pipeline: VoiceOrbMetalPipeline?
  @ObservationIgnored private var started = false

  func prepare() {
    guard !started else { return }
    started = true
    Task.detached(priority: .userInitiated) {
      let compiled = VoiceOrbMetalPipeline.build()
      await MainActor.run {
        VoiceOrbMetalCache.shared.pipeline = compiled
      }
    }
  }
}

/// Process-wide immutable Metal pipelines and sphere vertex buffer shared by all orb instances.
nonisolated final class VoiceOrbMetalPipeline: @unchecked Sendable {
  let device: MTLDevice
  let commandQueue: MTLCommandQueue
  let haloPipeline: MTLRenderPipelineState
  let particlePipeline: MTLRenderPipelineState
  let vertexBuffer: MTLBuffer
  let vertexCount: Int

  static func build() -> VoiceOrbMetalPipeline? { VoiceOrbMetalPipeline() }

  private init?() {
    guard let device = MTLCreateSystemDefaultDevice(),
      let commandQueue = device.makeCommandQueue(),
      let library = try? device.makeLibrary(source: Self.shaderSource, options: nil),
      let haloVert = library.makeFunction(name: "voiceOrbHaloVertex"),
      let haloFrag = library.makeFunction(name: "voiceOrbHaloFragment"),
      let partVert = library.makeFunction(name: "voiceOrbParticleVertex"),
      let partFrag = library.makeFunction(name: "voiceOrbParticleFragment")
    else { return nil }

    let haloDesc = MTLRenderPipelineDescriptor()
    haloDesc.vertexFunction = haloVert
    haloDesc.fragmentFunction = haloFrag
    haloDesc.colorAttachments[0].pixelFormat = .bgra8Unorm
    haloDesc.colorAttachments[0].isBlendingEnabled = false

    let partDesc = MTLRenderPipelineDescriptor()
    partDesc.vertexFunction = partVert
    partDesc.fragmentFunction = partFrag
    partDesc.colorAttachments[0].pixelFormat = .bgra8Unorm
    partDesc.colorAttachments[0].isBlendingEnabled = true
    partDesc.colorAttachments[0].rgbBlendOperation = .add
    partDesc.colorAttachments[0].alphaBlendOperation = .add
    partDesc.colorAttachments[0].sourceRGBBlendFactor = .one
    partDesc.colorAttachments[0].destinationRGBBlendFactor = .one
    partDesc.colorAttachments[0].sourceAlphaBlendFactor = .one
    partDesc.colorAttachments[0].destinationAlphaBlendFactor = .one

    guard let haloPipeline = try? device.makeRenderPipelineState(descriptor: haloDesc),
      let particlePipeline = try? device.makeRenderPipelineState(descriptor: partDesc)
    else { return nil }

    let points = Self.buildShell()
    guard
      let vertexBuffer = device.makeBuffer(
        bytes: points,
        length: points.count * MemoryLayout<SIMD4<Float>>.stride,
        options: .storageModeShared)
    else { return nil }

    self.device = device
    self.commandQueue = commandQueue
    self.haloPipeline = haloPipeline
    self.particlePipeline = particlePipeline
    self.vertexBuffer = vertexBuffer
    self.vertexCount = points.count
  }

  private static func buildShell() -> [SIMD4<Float>] {
    var points: [SIMD4<Float>] = []
    points.reserveCapacity(400)
    for ring in 1..<18 {
      let phi = Double(ring) * .pi / 18
      let r = sin(phi)
      let count = Int(35 * r)
      for index in 0..<count {
        let angle = (Double(index) + 0.12 * Double(ring)) * 2 * .pi / Double(count)
        points.append(
          SIMD4<Float>(
            Float(r * cos(angle)),
            Float(cos(phi)),
            Float(r * sin(angle)),
            Float(3 * angle + 4 * phi)))
      }
    }
    return points
  }

  private static let shaderSource = """
    #include <metal_stdlib>
    using namespace metal;

    struct VoiceOrbUniforms {
      float4 motion;
      float4 rotation;
      float4 tint;
      float4 viewport;
    };

    struct HaloOut {
      float4 position [[position]];
    };

    vertex HaloOut voiceOrbHaloVertex(uint vid [[vertex_id]]) {
      HaloOut out;
      float2 pos = float2(vid == 1 ? 3.0 : -1.0, vid == 2 ? 3.0 : -1.0);
      out.position = float4(pos, 0.0, 1.0);
      return out;
    }

    fragment float4 voiceOrbHaloFragment(
      HaloOut in [[stage_in]],
      constant VoiceOrbUniforms &u [[buffer(1)]]
    ) {
      float2 pt = in.position.xy / max(u.viewport.z, 1.0) - u.viewport.xy * 0.5;
      float d = length(pt) / 15.0;
      if (d >= 1.0) return float4(0.0);
      float t = 1.0 - d;
      float falloff = t * t * (1.6 - 0.6 * t);
      float alpha = (0.52 + 0.16 * u.motion.y) * falloff;
      return float4(u.tint.xyz * alpha, alpha);
    }

    struct ParticleOut {
      float4 position [[position]];
      float pointSize [[point_size]];
      float4 color;
      float radiusPx;
    };

    vertex ParticleOut voiceOrbParticleVertex(
      uint vid [[vertex_id]],
      device const float4 *points [[buffer(0)]],
      constant VoiceOrbUniforms &u [[buffer(1)]]
    ) {
      float4 p = points[vid];
      float t = u.motion.x;
      float level = u.motion.y;
      float radius = u.motion.z;
      float wave = sin(p.w + t * 1.48);
      float height = p.y + 0.068 * sin(p.x * 4.0 + p.z * 2.0 + t * 1.48) * (1.0 - p.y * p.y);
      float uCoord = p.x * u.rotation.x + p.z * u.rotation.y;
      float vCoord = p.z * u.rotation.x - p.x * u.rotation.y;
      float depth = height * u.rotation.w + vCoord * u.rotation.z;
      float scale = (radius + wave * (0.7 + level * 0.6)) * (1.0 + 0.16 * depth);
      float xPt = uCoord * scale;
      float yPt = (height * u.rotation.z - vCoord * u.rotation.w) * scale;
      float2 halfSize = max(u.viewport.xy * 0.5, float2(1.0));
      float2 ndc = float2(xPt / halfSize.x, -yPt / halfSize.y);

      float light = 0.36 + 0.34 * depth + 0.22 * wave + 0.18 * level;
      float lv = clamp(light, 0.0, 1.0);
      float sidePt = 0.38 + 0.72 * lv;
      float radiusPx = (sidePt * 0.5) * u.viewport.z;
      float softEdge = 1.1;
      float pointSize = max(2.0, (radiusPx + softEdge) * 2.0 + 1.0);

      ParticleOut out;
      out.position = float4(ndc, 0.0, 1.0);
      out.pointSize = pointSize;
      out.color = float4(mix(u.tint.xyz, float3(1.0), lv * lv * 0.52), min(1.0, (0.16 + 0.78 * lv * lv) * 1.25));
      out.radiusPx = radiusPx;
      return out;
    }

    fragment float4 voiceOrbParticleFragment(
      ParticleOut in [[stage_in]],
      float2 pc [[point_coord]]
    ) {
      float2 d = (pc - 0.5) * in.pointSize;
      float dist = length(d);
      float core = smoothstep(in.radiusPx + 1.1, max(0.0, in.radiusPx - 0.35), dist);
      float energy = min(1.0, (in.radiusPx + 0.25) * 1.15);
      float cov = core * energy;
      if (cov <= 0.002) discard_fragment();
      float a = in.color.a * cov;
      return float4(in.color.rgb * a, a);
    }
    """
}
