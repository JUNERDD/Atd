import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useVisibleFrameClock } from '../../components/use-shader-clock';
import {
  createLightFrameState,
  createStardustParams,
  paintLightFrame,
  syncLightCanvasSize,
  type LightPhase,
} from './call-light-motion';
import { StardustRenderer } from './stardust-gl';
import './call-light.css';

export type { LightPhase };

const LAYOUT_TRANSITION = { layout: { duration: 0.35, ease: [0.22, 0.72, 0.25, 1] as const } };
// Matches `.voice-orb .call-light` exit transition duration so stardust stays alive while shrinking out.
const COMPACT_EXIT_MS = 150;

export function CallLight({
  phase,
  level,
  compact = false,
  visible = true,
}: {
  phase: LightPhase;
  level: number | (() => number);
  compact?: boolean;
  visible?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<StardustRenderer | null>(null);
  const lastCssSizeRef = useRef<{ width: number; height: number } | null>(null);
  const prevVisibleRef = useRef(visible);
  const frame = useRef(createLightFrameState());
  const paramsRef = useRef(createStardustParams(compact));
  const reduce = Boolean(useReducedMotion());
  const muted = phase === 'hold';
  const [settled, setSettled] = useState(false);
  const [isGPU, setIsGPU] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [lastVisible, setLastVisible] = useState(visible);
  if (!muted && settled) setSettled(false);
  if (compact && collapsed) setCollapsed(false);
  if (visible !== lastVisible) {
    setLastVisible(visible);
    if (visible) {
      if (exiting) setExiting(false);
    } else if (compact && !reduce) {
      setExiting(true);
    }
  }
  if ((reduce || !compact) && exiting) setExiting(false);
  useEffect(() => {
    if (!exiting) return;
    const timer = window.setTimeout(() => setExiting(false), COMPACT_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [exiting]);
  const isCollapsed = !compact && collapsed;
  const shown = visible || exiting;
  const hidden = !shown || isCollapsed;
  const run = shown && !reduce && !(muted && settled);
  const active = run && !isCollapsed;

  const latestRef = useRef({
    phase,
    level,
    compact,
    visible,
    reduce,
    run,
    active,
    hidden,
    isCollapsed,
  });
  useLayoutEffect(() => {
    latestRef.current = {
      phase,
      level,
      compact,
      visible,
      reduce,
      run,
      active,
      hidden,
      isCollapsed,
    };
  });

  const readLevel = () => {
    const src = latestRef.current.level;
    return typeof src === 'function' ? src() : src;
  };

  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (!compact) {
      const initialRect = canvas.getBoundingClientRect();
      if (initialRect.width > 0 && initialRect.height > 0) {
        lastCssSizeRef.current = { width: initialRect.width, height: initialRect.height };
        syncLightCanvasSize(canvas, false, initialRect.width, initialRect.height);
      } else {
        lastCssSizeRef.current = null;
        syncLightCanvasSize(canvas, false);
      }
    } else {
      lastCssSizeRef.current = null;
      syncLightCanvasSize(canvas, true);
    }

    const repaintAfterBufferReset = () => {
      const r = rendererRef.current;
      const s = latestRef.current;
      if (!r || s.hidden) return;
      if (s.run && frame.current.initialized) {
        r.render(paramsRef.current);
      } else {
        paintLightFrame(
          r,
          frame.current,
          paramsRef.current,
          s.phase,
          s.run ? readLevel() : 0,
          s.compact,
          s.reduce,
          null,
        );
      }
    };
    const renderer = new StardustRenderer(canvas, compact, repaintAfterBufferReset);
    rendererRef.current = renderer;
    setIsGPU((prev) => (prev === renderer.isGPU ? prev : renderer.isGPU));
    if (latestRef.current.run && !latestRef.current.hidden) {
      paintLightFrame(
        renderer,
        frame.current,
        paramsRef.current,
        latestRef.current.phase,
        readLevel(),
        compact,
        latestRef.current.reduce,
        null,
      );
    }

    let observer: ResizeObserver | null = null;
    if (!compact && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const rect = entries[entries.length - 1]?.contentRect;
        if (!rect) return;
        const zero = rect.width <= 0 || rect.height <= 0;
        const wasCollapsed = latestRef.current.isCollapsed;
        latestRef.current.isCollapsed = zero;
        latestRef.current.hidden = !latestRef.current.visible || zero;
        setCollapsed((prev) => (prev === zero ? prev : zero));
        if (!zero) {
          lastCssSizeRef.current = { width: rect.width, height: rect.height };
          const resized = syncLightCanvasSize(canvas, false, rect.width, rect.height);
          if (resized || wasCollapsed) repaintAfterBufferReset();
        }
      });
      observer.observe(canvas);
    }

    let cancelled = false;
    let dprQuery: MediaQueryList | null = null;
    let dprListener: (() => void) | null = null;
    const watchDpr = () => {
      if (cancelled || typeof window === 'undefined' || typeof window.matchMedia !== 'function')
        return;
      const dpr = window.devicePixelRatio || 1;
      const query = window.matchMedia(`(resolution: ${dpr}dppx)`);
      if (!query || typeof query.addEventListener !== 'function') return;
      dprQuery = query;
      dprListener = () => {
        if (cancelled) return;
        const css = lastCssSizeRef.current;
        if (syncLightCanvasSize(canvas, compact, css?.width, css?.height))
          repaintAfterBufferReset();
        watchDpr();
      };
      query.addEventListener('change', dprListener, { once: true });
    };
    watchDpr();

    return () => {
      cancelled = true;
      if (dprQuery && dprListener) dprQuery.removeEventListener('change', dprListener);
      observer?.disconnect();
      renderer.dispose();
      if (rendererRef.current === renderer) rendererRef.current = null;
    };
  }, [compact]);

  useVisibleFrameClock(ref, 0, active, isGPU ? 0 : 1000 / 30, 0, (_canvas, ms) => {
    const renderer = rendererRef.current;
    if (!latestRef.current.active || !renderer) return;
    if (ms === 0 && frame.current.initialized && frame.current.lastClock === null) {
      frame.current.lastClock = 0;
      return;
    }
    if (
      paintLightFrame(
        renderer,
        frame.current,
        paramsRef.current,
        phase,
        readLevel(),
        compact,
        reduce,
        ms,
      )
    ) {
      setSettled(true);
    }
  });

  useLayoutEffect(() => {
    const becameVisible = visible && !prevVisibleRef.current;
    prevVisibleRef.current = visible;
    const renderer = rendererRef.current;
    if (!renderer || hidden) return;
    if (becameVisible) {
      frame.current.initialized = false;
      frame.current.lastClock = null;
      paintLightFrame(
        renderer,
        frame.current,
        paramsRef.current,
        phase,
        run ? readLevel() : 0,
        compact,
        reduce,
        null,
      );
      return;
    }
    if (!run) {
      paintLightFrame(renderer, frame.current, paramsRef.current, phase, 0, compact, reduce, null);
    }
  }, [visible, run, hidden, phase, compact, reduce]);

  const canvas = <canvas ref={ref} width={compact ? 110 : 800} height={compact ? 88 : 640} />;
  if (compact) {
    return (
      <span className="call-light" aria-hidden="true" data-muted={muted} data-visible={visible}>
        {canvas}
      </span>
    );
  }
  return (
    <motion.div
      layout={!reduce}
      transition={LAYOUT_TRANSITION}
      className="call-light"
      aria-hidden="true"
      data-muted={muted}
    >
      {canvas}
    </motion.div>
  );
}
