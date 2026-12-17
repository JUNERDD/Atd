import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawStardust2D, getSphereGeometry, type StardustParams } from './stardust';
import { StardustRenderer } from './stardust-gl';

function makeParams(overrides: Partial<StardustParams> = {}): StardustParams {
  return {
    t: 1.6,
    amp: 0.35,
    hue: 208,
    reply: 0,
    think: 0,
    scale: 1,
    compact: false,
    ...overrides,
  };
}

function makeMock2DContext() {
  const gradient = { addColorStop: vi.fn() };
  const ctx = {
    fillStyle: '',
    globalCompositeOperation: '',
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, raw: ctx, gradient };
}

interface MockGLOptions {
  compileOk?: boolean;
  linkOk?: boolean;
  contextLost?: boolean;
}

function makeMockWebGL2(opts: MockGLOptions = {}) {
  let lost = opts.contextLost ?? false;
  let compileOk = opts.compileOk ?? true;
  let linkOk = opts.linkOk ?? true;
  const loseContext = vi.fn(() => {
    lost = true;
  });
  let nextId = 1;
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    DEPTH_TEST: 0x0b71,
    BLEND: 0x0be2,
    ONE: 1,
    COLOR_BUFFER_BIT: 0x4000,
    TRIANGLES: 4,
    POINTS: 0,
    isContextLost: vi.fn(() => lost),
    createShader: vi.fn(() => ({ id: nextId++ })),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => compileOk),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({ id: nextId++ })),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => linkOk),
    deleteProgram: vi.fn(),
    createVertexArray: vi.fn(() => ({ id: nextId++ })),
    deleteVertexArray: vi.fn(),
    createBuffer: vi.fn(() => ({ id: nextId++ })),
    deleteBuffer: vi.fn(),
    bindVertexArray: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    disable: vi.fn(),
    enable: vi.fn(),
    clearColor: vi.fn(),
    blendFunc: vi.fn(),
    getUniformLocation: vi.fn((_prog: unknown, name: string) => ({ name })),
    viewport: vi.fn(),
    clear: vi.fn(),
    useProgram: vi.fn(),
    uniform1f: vi.fn(),
    uniform2f: vi.fn(),
    uniform4f: vi.fn(),
    drawArrays: vi.fn(),
    getExtension: vi.fn((name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null)),
  };
  return {
    gl: gl as unknown as WebGL2RenderingContext,
    raw: gl,
    loseContext,
    setLost: (v: boolean) => {
      lost = v;
    },
    setCompileOk: (v: boolean) => {
      compileOk = v;
    },
    setLinkOk: (v: boolean) => {
      linkOk = v;
    },
  };
}

function makeCanvas(
  width: number,
  height: number,
  getContextImpl: (type: string) => unknown,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  vi.spyOn(canvas, 'getContext').mockImplementation(
    getContextImpl as unknown as HTMLCanvasElement['getContext'],
  );
  return canvas;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('stardust geometry and Canvas 2D fallback', () => {
  it('lazily caches compact and full sphere geometry on the unit sphere', () => {
    const smallA = getSphereGeometry(true);
    const smallB = getSphereGeometry(true);
    const fullA = getSphereGeometry(false);
    const fullB = getSphereGeometry(false);

    expect(smallA).toBe(smallB);
    expect(fullA).toBe(fullB);
    expect(smallA.count).toBeGreaterThan(0);
    expect(fullA.count).toBeGreaterThan(smallA.count);
    expect(smallA.data.length).toBe(smallA.count * 5);
    expect(fullA.data.length).toBe(fullA.count * 5);

    for (const sphere of [smallA, fullA]) {
      for (let i = 0; i < sphere.data.length; i += 5) {
        const x = sphere.data[i]!;
        const y = sphere.data[i + 1]!;
        const z = sphere.data[i + 2]!;
        const a = sphere.data[i + 3]!;
        const b = sphere.data[i + 4]!;
        expect(x * x + y * y + z * z).toBeCloseTo(1, 5);
        expect(a * a + b * b).toBeCloseTo(x * x + z * z, 5);
      }
    }
  });

  it('draws halos and batched points in Canvas 2D fallback and grows buckets cleanly', () => {
    const { ctx, raw } = makeMock2DContext();
    drawStardust2D(ctx, 90, 72, makeParams({ compact: true, hue: -30, amp: 1 }));
    expect(raw.createRadialGradient).toHaveBeenCalledTimes(2);
    expect(raw.globalCompositeOperation).toBe('lighter');
    expect(raw.arc.mock.calls.length).toBe(getSphereGeometry(true).count);
    expect(raw.fill.mock.calls.length).toBeGreaterThan(0);

    raw.arc.mockClear();
    drawStardust2D(ctx, 800, 640, makeParams({ compact: false, hue: 740, think: 1, reply: 1 }));
    expect(raw.arc.mock.calls.length).toBe(getSphereGeometry(false).count);
  });
});

describe('StardustRenderer WebGL2 and fallback lifecycle', () => {
  it('sets blendFunc once on init, caches viewport, and issues 2 GPU draw calls per frame', () => {
    const mock = makeMockWebGL2();
    const canvas = makeCanvas(400, 320, (t) => (t === 'webgl2' ? mock.gl : null));
    const renderer = new StardustRenderer(canvas, false);

    expect(renderer.isGPU).toBe(true);
    expect(mock.raw.blendFunc).toHaveBeenCalledTimes(1);
    expect(mock.raw.blendFunc).toHaveBeenCalledWith(mock.raw.ONE, mock.raw.ONE);

    renderer.render(makeParams());
    renderer.render(makeParams({ t: 2.0 }));

    // blendFunc must not be re-issued per frame; viewport is cached while size is unchanged.
    expect(mock.raw.blendFunc).toHaveBeenCalledTimes(1);
    expect(mock.raw.viewport).toHaveBeenCalledTimes(1);
    expect(mock.raw.viewport).toHaveBeenCalledWith(0, 0, 400, 320);
    expect(mock.raw.drawArrays).toHaveBeenCalledTimes(4);
    expect(mock.raw.drawArrays).toHaveBeenNthCalledWith(1, mock.raw.TRIANGLES, 0, 3);
    expect(mock.raw.drawArrays).toHaveBeenNthCalledWith(
      2,
      mock.raw.POINTS,
      0,
      getSphereGeometry(false).count,
    );

    canvas.width = 600;
    canvas.height = 480;
    renderer.render(makeParams());
    expect(mock.raw.viewport).toHaveBeenCalledTimes(2);
    expect(mock.raw.viewport).toHaveBeenLastCalledWith(0, 0, 600, 480);

    canvas.width = 0;
    renderer.render(makeParams());
    expect(mock.raw.drawArrays).toHaveBeenCalledTimes(6);

    renderer.dispose();
  });

  it('handles webglcontextlost and webglcontextrestored cleanly', () => {
    const mock = makeMockWebGL2();
    const canvas = makeCanvas(400, 320, (t) => (t === 'webgl2' ? mock.gl : null));
    const onRestore = vi.fn();
    const renderer = new StardustRenderer(canvas, true, onRestore);

    renderer.render(makeParams({ compact: true }));
    expect(mock.raw.drawArrays).toHaveBeenCalledTimes(2);

    const lostEvent = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(lostEvent);
    expect(lostEvent.defaultPrevented).toBe(true);

    renderer.render(makeParams({ compact: true }));
    expect(mock.raw.drawArrays).toHaveBeenCalledTimes(2);

    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(mock.raw.blendFunc).toHaveBeenCalledTimes(2);

    // Viewport cache resets on restore so next render re-applies gl.viewport.
    renderer.render(makeParams({ compact: true }));
    expect(mock.raw.viewport).toHaveBeenCalledTimes(2);
    expect(mock.raw.drawArrays).toHaveBeenCalledTimes(4);

    // If re-init fails on restore, onRestore is skipped and render does not throw.
    mock.setCompileOk(false);
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(onRestore).toHaveBeenCalledTimes(1);
    renderer.render(makeParams({ compact: true }));
    expect(mock.raw.drawArrays).toHaveBeenCalledTimes(4);

    renderer.dispose();
  });

  it('disposes GL objects idempotently and only calls loseContext when detached', async () => {
    const attachedMock = makeMockWebGL2();
    const attachedCanvas = makeCanvas(200, 160, (t) => (t === 'webgl2' ? attachedMock.gl : null));
    document.body.appendChild(attachedCanvas);
    const attached = new StardustRenderer(attachedCanvas, true);
    attached.dispose();
    attached.dispose();
    await Promise.resolve();
    expect(attachedMock.raw.deleteProgram).toHaveBeenCalledTimes(2);
    expect(attachedMock.raw.deleteVertexArray).toHaveBeenCalledTimes(2);
    expect(attachedMock.raw.deleteBuffer).toHaveBeenCalledTimes(1);
    expect(attachedMock.loseContext).not.toHaveBeenCalled();

    const detachedMock = makeMockWebGL2();
    const detachedCanvas = makeCanvas(200, 160, (t) => (t === 'webgl2' ? detachedMock.gl : null));
    const detached = new StardustRenderer(detachedCanvas, true);
    detached.dispose();
    detached.render(makeParams({ compact: true }));
    await Promise.resolve();
    expect(detachedMock.raw.drawArrays).not.toHaveBeenCalled();
    expect(detachedMock.loseContext).toHaveBeenCalledTimes(1);
  });

  it('falls back to Canvas 2D when WebGL2 is absent and handles shader compile failure', () => {
    const ctx2d = makeMock2DContext();
    const canvas2d = makeCanvas(90, 72, (t) => (t === '2d' ? ctx2d.ctx : null));
    const fallback = new StardustRenderer(canvas2d, true);
    expect(fallback.isGPU).toBe(false);
    fallback.render(makeParams({ compact: true }));
    expect(ctx2d.raw.createRadialGradient).toHaveBeenCalledTimes(2);
    fallback.dispose();

    const brokenGl = makeMockWebGL2({ linkOk: false });
    const getContext = vi.fn((t: string) => (t === 'webgl2' ? brokenGl.gl : ctx2d.ctx));
    const brokenCanvas = makeCanvas(90, 72, getContext);
    const failed = new StardustRenderer(brokenCanvas, true);
    expect(failed.isGPU).toBe(false);
    expect(brokenGl.loseContext).toHaveBeenCalledTimes(1);
    expect(getContext).not.toHaveBeenCalledWith('2d');
    failed.render(makeParams({ compact: true }));
    failed.dispose();
  });

  it('batches all shader compiles and program links before synchronous status queries', () => {
    const order: string[] = [];
    const mock = makeMockWebGL2();
    mock.raw.compileShader.mockImplementation(() => order.push('compile'));
    mock.raw.linkProgram.mockImplementation(() => order.push('link'));
    mock.raw.getShaderParameter.mockImplementation(() => {
      order.push('getShaderParam');
      return true;
    });
    mock.raw.getProgramParameter.mockImplementation(() => {
      order.push('getProgramParam');
      return true;
    });
    const canvas = makeCanvas(110, 88, (t) => (t === 'webgl2' ? mock.gl : null));
    const renderer = new StardustRenderer(canvas, true);
    expect(renderer.isGPU).toBe(true);
    const lastLink = order.lastIndexOf('link');
    const firstQuery = order.findIndex((op) => op === 'getShaderParam' || op === 'getProgramParam');
    expect(lastLink).toBeGreaterThanOrEqual(0);
    expect(firstQuery).toBeGreaterThan(lastLink);
    renderer.dispose();
  });
});
