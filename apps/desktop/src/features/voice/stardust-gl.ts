import { drawStardust2D, getSphereGeometry, type StardustParams } from './stardust';
import { HALO_FRAG, HALO_VERT, PARTICLE_FRAG, PARTICLE_VERT } from './stardust-shaders';

interface GLResources {
  haloProgram: WebGLProgram;
  haloVao: WebGLVertexArrayObject;
  haloHue: WebGLUniformLocation | null;
  haloCompact: WebGLUniformLocation | null;
  haloT: WebGLUniformLocation | null;
  haloRes: WebGLUniformLocation | null;
  haloScale: WebGLUniformLocation | null;
  haloAmp: WebGLUniformLocation | null;
  particleProgram: WebGLProgram;
  particleVao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  count: number;
  pT: WebGLUniformLocation | null;
  pAmp: WebGLUniformLocation | null;
  pHue: WebGLUniformLocation | null;
  pThink: WebGLUniformLocation | null;
  pScale: WebGLUniformLocation | null;
  pCompact: WebGLUniformLocation | null;
  pPointSize: WebGLUniformLocation | null;
  pRadius: WebGLUniformLocation | null;
  pFocusSin: WebGLUniformLocation | null;
  pRes: WebGLUniformLocation | null;
  pRot: WebGLUniformLocation | null;
  pWave: WebGLUniformLocation | null;
}

function startShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

function attachAndLink(
  gl: WebGL2RenderingContext,
  vs: WebGLShader,
  fs: WebGLShader,
): WebGLProgram | null {
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  return program;
}

function verifyProgram(
  gl: WebGL2RenderingContext,
  program: WebGLProgram | null,
  vs: WebGLShader,
  fs: WebGLShader,
): boolean {
  if (!program) return false;
  return Boolean(
    gl.getProgramParameter(program, gl.LINK_STATUS) &&
    gl.getShaderParameter(vs, gl.COMPILE_STATUS) &&
    gl.getShaderParameter(fs, gl.COMPILE_STATUS),
  );
}

function initGLResources(gl: WebGL2RenderingContext, compact: boolean): GLResources | null {
  // Dispatch all compiles and both links before querying status so ANGLE/Metal can parallelize them.
  const haloVs = startShader(gl, gl.VERTEX_SHADER, HALO_VERT);
  const haloFs = startShader(gl, gl.FRAGMENT_SHADER, HALO_FRAG);
  const partVs = startShader(gl, gl.VERTEX_SHADER, PARTICLE_VERT);
  const partFs = startShader(gl, gl.FRAGMENT_SHADER, PARTICLE_FRAG);
  if (!haloVs || !haloFs || !partVs || !partFs) {
    if (haloVs) gl.deleteShader(haloVs);
    if (haloFs) gl.deleteShader(haloFs);
    if (partVs) gl.deleteShader(partVs);
    if (partFs) gl.deleteShader(partFs);
    return null;
  }
  const haloProgram = attachAndLink(gl, haloVs, haloFs);
  const particleProgram = attachAndLink(gl, partVs, partFs);
  const programsOk =
    verifyProgram(gl, haloProgram, haloVs, haloFs) &&
    verifyProgram(gl, particleProgram, partVs, partFs);
  gl.deleteShader(haloVs);
  gl.deleteShader(haloFs);
  gl.deleteShader(partVs);
  gl.deleteShader(partFs);
  if (!programsOk || !haloProgram || !particleProgram) {
    if (haloProgram) gl.deleteProgram(haloProgram);
    if (particleProgram) gl.deleteProgram(particleProgram);
    return null;
  }
  const haloVao = gl.createVertexArray();
  const particleVao = gl.createVertexArray();
  const vbo = gl.createBuffer();
  if (!haloVao || !particleVao || !vbo) {
    gl.deleteProgram(haloProgram);
    gl.deleteProgram(particleProgram);
    if (haloVao) gl.deleteVertexArray(haloVao);
    if (particleVao) gl.deleteVertexArray(particleVao);
    if (vbo) gl.deleteBuffer(vbo);
    return null;
  }
  const sphere = getSphereGeometry(compact);
  gl.bindVertexArray(particleVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, sphere.data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  gl.disable(gl.DEPTH_TEST);
  gl.clearColor(0, 0, 0, 0);
  gl.blendFunc(gl.ONE, gl.ONE);
  return {
    haloProgram,
    haloVao,
    haloHue: gl.getUniformLocation(haloProgram, 'u_hue'),
    haloCompact: gl.getUniformLocation(haloProgram, 'u_compact'),
    haloT: gl.getUniformLocation(haloProgram, 'u_t'),
    haloRes: gl.getUniformLocation(haloProgram, 'u_res'),
    haloScale: gl.getUniformLocation(haloProgram, 'u_scale'),
    haloAmp: gl.getUniformLocation(haloProgram, 'u_amp'),
    particleProgram,
    particleVao,
    vbo,
    count: sphere.count,
    pT: gl.getUniformLocation(particleProgram, 'u_t'),
    pAmp: gl.getUniformLocation(particleProgram, 'u_amp'),
    pHue: gl.getUniformLocation(particleProgram, 'u_hue'),
    pThink: gl.getUniformLocation(particleProgram, 'u_think'),
    pScale: gl.getUniformLocation(particleProgram, 'u_scale'),
    pCompact: gl.getUniformLocation(particleProgram, 'u_compact'),
    pPointSize: gl.getUniformLocation(particleProgram, 'u_pointSize'),
    pRadius: gl.getUniformLocation(particleProgram, 'u_radius'),
    pFocusSin: gl.getUniformLocation(particleProgram, 'u_focusSin'),
    pRes: gl.getUniformLocation(particleProgram, 'u_res'),
    pRot: gl.getUniformLocation(particleProgram, 'u_rot'),
    pWave: gl.getUniformLocation(particleProgram, 'u_wave'),
  };
}

/**
 * GPU-accelerated WebGL2 renderer for the voice stardust orb (2 draw calls, zero per-frame
 * heap allocations, no CPU point loop). Falls back cleanly to Canvas 2D when WebGL2 is absent.
 */
export class StardustRenderer {
  readonly isGPU: boolean;
  private gl: WebGL2RenderingContext | null = null;
  private res: GLResources | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private viewportW = 0;
  private viewportH = 0;
  private lost = false;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly compact: boolean,
    private readonly onRestore?: () => void,
  ) {
    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
        powerPreference: 'low-power',
      });
    } catch {
      gl = null;
    }
    if (gl && !gl.isContextLost()) {
      const resources = initGLResources(gl, compact);
      if (resources) {
        this.gl = gl;
        this.res = resources;
        this.isGPU = true;
        canvas.addEventListener('webglcontextlost', this.handleLost);
        canvas.addEventListener('webglcontextrestored', this.handleRestored);
        return;
      }
      // Once getContext('webgl2') succeeds, the canvas cannot acquire a 2D context; release cleanly.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    this.isGPU = false;
    this.ctx2d = gl ? null : canvas.getContext('2d');
  }

  private readonly handleLost = (event: Event) => {
    event.preventDefault();
    this.lost = true;
    this.res = null;
  };

  private readonly handleRestored = () => {
    if (this.disposed || !this.gl) return;
    this.lost = false;
    this.viewportW = 0;
    this.viewportH = 0;
    this.res = initGLResources(this.gl, this.compact);
    if (this.res) this.onRestore?.();
  };

  render(params: StardustParams): void {
    if (this.disposed) return;
    const width = this.canvas.width;
    const height = this.canvas.height;
    if (width <= 0 || height <= 0) return;

    if (this.gl && this.res && !this.lost) {
      const gl = this.gl;
      const r = this.res;
      if (width !== this.viewportW || height !== this.viewportH) {
        gl.viewport(0, 0, width, height);
        this.viewportW = width;
        this.viewportH = height;
      }
      const { t, amp, hue, reply, think, scale, compact } = params;
      const compactFlag = compact ? 1 : 0;
      const radius = 105 + amp * 15 + 3.6 * Math.sin(t * 1.7);
      const pitch = 0.38 + 0.29 * Math.sin(t * 0.56) + 0.23 * reply;
      const rotate = 0.36 * t + 0.24 * Math.sin(0.52 * t);
      const phase = 1.56 * t;

      // Clear signals LoadAction=Clear on TBDR GPUs so stale tile contents are never loaded.
      gl.clear(gl.COLOR_BUFFER_BIT);

      // Pass 1: Analytical radial halos overwrite the cleared buffer directly.
      gl.disable(gl.BLEND);
      gl.useProgram(r.haloProgram);
      gl.bindVertexArray(r.haloVao);
      gl.uniform1f(r.haloHue, hue);
      gl.uniform1f(r.haloCompact, compactFlag);
      gl.uniform1f(r.haloT, t);
      gl.uniform2f(r.haloRes, width, height);
      gl.uniform1f(r.haloScale, scale);
      gl.uniform1f(r.haloAmp, amp);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Pass 2: Point-sprite sphere with premultiplied additive blending (`lighter`).
      gl.enable(gl.BLEND);
      gl.useProgram(r.particleProgram);
      gl.bindVertexArray(r.particleVao);
      gl.uniform1f(r.pT, t);
      gl.uniform1f(r.pAmp, amp);
      gl.uniform1f(r.pHue, hue);
      gl.uniform1f(r.pThink, think);
      gl.uniform1f(r.pScale, scale);
      gl.uniform1f(r.pCompact, compactFlag);
      gl.uniform1f(r.pPointSize, compact ? 4.6 : 1);
      gl.uniform1f(r.pRadius, radius);
      gl.uniform1f(r.pFocusSin, 0.68 * Math.sin(2.9 * t));
      gl.uniform2f(r.pRes, width, height);
      gl.uniform4f(r.pRot, Math.cos(rotate), Math.sin(rotate), Math.cos(pitch), Math.sin(pitch));
      gl.uniform4f(
        r.pWave,
        phase,
        Math.sin(phase),
        Math.cos(phase),
        0.5 + 0.38 * Math.sin(t * 0.66),
      );
      gl.drawArrays(gl.POINTS, 0, r.count);
      return;
    }

    if (this.ctx2d) {
      drawStardust2D(this.ctx2d, width, height, params);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.handleLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleRestored);
    const gl = this.gl;
    const res = this.res;
    this.res = null;
    if (gl && !gl.isContextLost()) {
      if (res) {
        gl.deleteProgram(res.haloProgram);
        gl.deleteProgram(res.particleProgram);
        gl.deleteVertexArray(res.haloVao);
        gl.deleteVertexArray(res.particleVao);
        gl.deleteBuffer(res.vbo);
      }
      // Only force-release the context when the canvas actually unmounted (not StrictMode remount).
      const canvas = this.canvas;
      queueMicrotask(() => {
        if (!canvas.isConnected && !gl.isContextLost()) {
          gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
      });
    }
    this.gl = null;
    this.ctx2d = null;
  }
}
