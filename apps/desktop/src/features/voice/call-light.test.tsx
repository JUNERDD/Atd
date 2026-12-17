import { useLayoutEffect } from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StardustParams } from './stardust';
import { StardustRenderer } from './stardust-gl';
import { CallLight, type LightPhase } from './call-light';

const motionState = vi.hoisted(() => ({ reduced: false }));
vi.mock('motion/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('motion/react')>()),
  useReducedMotion: () => motionState.reduced,
}));

type ResizeCallback = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void;

class MockResizeObserver implements ResizeObserver {
  static instances: MockResizeObserver[] = [];
  targets: Element[] = [];
  disconnected = false;
  constructor(readonly callback: ResizeCallback) {
    MockResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  unobserve(target: Element) {
    this.targets = this.targets.filter((t) => t !== target);
  }
  disconnect() {
    this.disconnected = true;
  }
  emit(width: number, height: number) {
    const target = this.targets[0] ?? document.createElement('canvas');
    const entry = {
      target,
      contentRect: { width, height } as DOMRectReadOnly,
    } as ResizeObserverEntry;
    this.callback([entry], this);
  }
}

let savedResizeObserver: typeof ResizeObserver;
let savedMatchMedia: typeof window.matchMedia;
let savedDpr: PropertyDescriptor | undefined;
let dprListeners: Array<() => void> = [];
let rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
let nextRafId = 1;
let nowMs = 1000;

function flushRaf(stepMs: number) {
  nowMs += stepMs;
  const pending = rafCallbacks;
  rafCallbacks = [];
  for (const item of pending) item.cb(nowMs);
}

function setDpr(value: number) {
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value });
}

beforeEach(() => {
  motionState.reduced = false;
  MockResizeObserver.instances = [];
  dprListeners = [];
  rafCallbacks = [];
  nextRafId = 1;
  nowMs = 1000;

  savedResizeObserver = globalThis.ResizeObserver;
  savedMatchMedia = window.matchMedia;
  savedDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  setDpr(2);

  window.matchMedia = vi.fn((media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: (_event: string, listener: EventListenerOrEventListenerObject) => {
      if (media.includes('resolution') && typeof listener === 'function') {
        dprListeners.push(listener as () => void);
      }
    },
    removeEventListener: (_event: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        dprListeners = dprListeners.filter((fn) => fn !== listener);
      }
    },
    dispatchEvent: () => true,
  }));

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = nextRafId++;
    rafCallbacks.push({ id, cb });
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    rafCallbacks = rafCallbacks.filter((item) => item.id !== id);
  });
});

afterEach(() => {
  globalThis.ResizeObserver = savedResizeObserver;
  window.matchMedia = savedMatchMedia;
  if (savedDpr) Object.defineProperty(window, 'devicePixelRatio', savedDpr);
  else delete (window as { devicePixelRatio?: number }).devicePixelRatio;
});

function spyRender() {
  const snapshots: StardustParams[] = [];
  const spy = vi.spyOn(StardustRenderer.prototype, 'render').mockImplementation((params) => {
    snapshots.push({ ...params });
  });
  return { spy, snapshots };
}

describe('CallLight lifecycle and performance regressions', () => {
  it('paints frame 0 during useLayoutEffect on animated mount (no blank-frame gap)', () => {
    const { spy } = spyRender();
    let rendersAtLayout = -1;

    function Probe() {
      useLayoutEffect(() => {
        // Parent layout effect runs immediately after child layout effects and before browser paint / useEffect.
        rendersAtLayout = spy.mock.calls.length;
      }, []);
      return <CallLight phase="ready" level={0.2} />;
    }

    render(<Probe />);
    expect(rendersAtLayout).toBe(1);
  });

  it('paints frame 0 exactly once on reduced-motion mount and on compact/phase changes', () => {
    motionState.reduced = true;
    const { spy, snapshots } = spyRender();

    const { rerender } = render(<CallLight phase="ready" level={0.4} />);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(snapshots[0]?.hue).toBe(208);

    rerender(<CallLight phase="thinking" level={0.4} />);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(snapshots[1]?.think).toBe(1);

    rerender(<CallLight phase="thinking" level={0.4} compact />);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(snapshots[2]?.compact).toBe(true);
  });

  it('repaints synchronously on ResizeObserver un-collapse even with stale state or unchanged size', () => {
    const { spy } = spyRender();
    const { container } = render(<CallLight phase="ready" level={() => 0.3} />);
    const canvas = container.querySelector('canvas')!;
    const observer = MockResizeObserver.instances[0]!;

    // Set an explicit CSS size so canvas resizes to 600x480 (at DPR 2).
    act(() => observer.emit(300, 240));
    expect(canvas.width).toBe(600);
    expect(canvas.height).toBe(480);

    // Collapse to 0x0: animation loop stops and DPR changes do not paint while hidden.
    act(() => observer.emit(0, 0));
    spy.mockClear();
    expect(rafCallbacks).toHaveLength(0);

    // Un-collapse to a DIFFERENT size: must paint synchronously INSIDE the ResizeObserver callback
    // before React commits setCollapsed(false).
    let syncRendersDuringResize = 0;
    act(() => {
      observer.emit(350, 280);
      syncRendersDuringResize = spy.mock.calls.length;
    });
    expect(syncRendersDuringResize).toBe(1);
    expect(canvas.width).toBe(700);
    expect(canvas.height).toBe(560);

    // Collapse again, then un-collapse back to the EXACT SAME pixel dimensions (700x560).
    act(() => observer.emit(0, 0));
    spy.mockClear();
    let syncRendersSameSize = 0;
    act(() => {
      observer.emit(350, 280);
      syncRendersSameSize = spy.mock.calls.length;
    });
    expect(syncRendersSameSize).toBe(1);
    expect(canvas.width).toBe(700);
    expect(canvas.height).toBe(560);
  });

  it('reads dynamic level getter per frame without React re-renders and clamps invalid levels', () => {
    const { snapshots } = spyRender();
    let currentLevel = 0;
    const getLevel = () => currentLevel;

    render(<CallLight phase="ready" level={getLevel} />);
    const initialHue = snapshots.at(-1)!.hue;
    expect(initialHue).toBe(208);

    // Level rises above 0.02 -> transitions effectivePhase ready -> user (hue 191) without re-render.
    currentLevel = 0.8;
    act(() => flushRaf(40));
    act(() => flushRaf(40));
    expect(snapshots.at(-1)!.amp).toBeGreaterThan(0.2);
    expect(snapshots.at(-1)!.hue).toBeLessThan(initialHue);

    // Non-finite level safely clamps to 0 without producing NaN params.
    currentLevel = Number.NaN;
    act(() => flushRaf(40));
    expect(Number.isFinite(snapshots.at(-1)!.amp)).toBe(true);
    expect(Number.isFinite(snapshots.at(-1)!.scale)).toBe(true);
  });

  it('settles hold phase to stop RAF ticks and resumes when phase leaves hold', () => {
    const { spy } = spyRender();
    const { rerender } = render(<CallLight phase="hold" level={0} />);

    // Advance enough ticks for hold/muted smoothing to reach settled threshold.
    for (let i = 0; i < 60 && rafCallbacks.length > 0; i++) {
      act(() => flushRaf(40));
    }
    expect(rafCallbacks).toHaveLength(0);
    const settledCount = spy.mock.calls.length;

    // Leaving hold resumes animation.
    rerender(<CallLight phase="ready" level={0} />);
    expect(rafCallbacks.length).toBeGreaterThan(0);
    act(() => flushRaf(40));
    expect(spy.mock.calls.length).toBeGreaterThan(settledCount);
  });

  it('handles compact mode 5:4 sizing without ResizeObserver and reacts to DPR changes', () => {
    const { spy } = spyRender();
    const { container } = render(<CallLight phase="ready" level={0} compact />);
    const canvas = container.querySelector('canvas')!;

    expect(MockResizeObserver.instances).toHaveLength(0);
    expect(container.querySelector('span.call-light')).not.toBeNull();
    expect(canvas.width * 4).toBe(canvas.height * 5);

    const beforeWidth = canvas.width;
    spy.mockClear();
    setDpr(1);
    act(() => {
      for (const listener of dprListeners.splice(0)) listener();
    });
    expect(canvas.width).toBeLessThan(beforeWidth);
    expect(canvas.width * 4).toBe(canvas.height * 5);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('skips DPR repaint while collapsed and repaints on non-collapsed resize', () => {
    const { spy } = spyRender();
    render(<CallLight phase="ready" level={0} />);
    const observer = MockResizeObserver.instances[0]!;

    act(() => observer.emit(0, 0));
    spy.mockClear();

    setDpr(1);
    act(() => {
      for (const listener of dprListeners.splice(0)) listener();
    });
    expect(spy).not.toHaveBeenCalled();

    // Un-collapsing after a DPR change while hidden must repaint even if size already matches.
    act(() => observer.emit(400, 320));
    expect(spy).toHaveBeenCalled();
  });

  it('accepts all LightPhase values without throwing', () => {
    motionState.reduced = true;
    const { spy } = spyRender();
    const phases: LightPhase[] = [
      'thinking',
      'connecting',
      'user',
      'answer',
      'ready',
      'hold',
      'approval',
    ];
    const { rerender } = render(<CallLight phase={phases[0]!} level={0.5} />);
    for (const phase of phases.slice(1)) {
      rerender(<CallLight phase={phase} level={0.5} />);
    }
    expect(spy).toHaveBeenCalledTimes(phases.length);
  });

  it('disposes renderer and disconnects ResizeObserver on unmount', () => {
    spyRender();
    const disposeSpy = vi.spyOn(StardustRenderer.prototype, 'dispose');
    const { unmount } = render(<CallLight phase="ready" level={0} />);
    const observer = MockResizeObserver.instances[0]!;

    unmount();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(observer.disconnected).toBe(true);
    expect(dprListeners).toHaveLength(0);
  });

  it('pre-warms without RAF when visible=false and snaps fresh phase on visible=true without recreating renderer', () => {
    const { spy, snapshots } = spyRender();
    const disposeSpy = vi.spyOn(StardustRenderer.prototype, 'dispose');
    const { container, rerender } = render(
      <CallLight phase="thinking" level={() => 0.5} compact visible={false} />,
    );

    expect(container.querySelector('.call-light')?.getAttribute('data-visible')).toBe('false');
    expect(spy).not.toHaveBeenCalled();
    expect(rafCallbacks).toHaveLength(0);

    // Becoming visible paints frame 0 synchronously for the target phase and starts RAF without disposing.
    rerender(<CallLight phase="thinking" level={() => 0.5} compact visible />);
    expect(container.querySelector('.call-light')?.getAttribute('data-visible')).toBe('true');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(snapshots[0]?.hue).toBe(232);
    expect(rafCallbacks.length).toBeGreaterThan(0);

    // Hiding keeps RAF alive briefly through the compact exit transition, then stops cleanly while preserving the warm renderer.
    vi.useFakeTimers();
    try {
      rerender(<CallLight phase="thinking" level={() => 0.5} compact visible={false} />);
      expect(rafCallbacks.length).toBeGreaterThan(0);
      act(() => {
        vi.advanceTimersByTime(160);
      });
      expect(rafCallbacks).toHaveLength(0);
      expect(disposeSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }

    rerender(<CallLight phase="user" level={() => 0.9} compact visible />);
    expect(snapshots.at(-1)?.hue).toBe(191);
    expect(disposeSpy).not.toHaveBeenCalled();
  });
});
