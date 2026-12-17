import type { StardustParams } from './stardust';
import type { StardustRenderer } from './stardust-gl';

export type LightPhase =
  | 'thinking'
  | 'connecting'
  | 'user'
  | 'answer'
  | 'ready'
  | 'hold'
  | 'approval';

export interface LightFrameState {
  t: number;
  amp: number;
  think: number;
  reply: number;
  muting: number;
  approval: number;
  hue: number;
  breath: number;
  initialized: boolean;
  lastClock: number | null;
}

export function createLightFrameState(): LightFrameState {
  return {
    t: 1.6,
    amp: 0,
    think: 0,
    reply: 0,
    muting: 0,
    approval: 0,
    hue: 208,
    breath: 0,
    initialized: false,
    lastClock: null,
  };
}

export function createStardustParams(compact: boolean): StardustParams {
  return { t: 1.6, amp: 0, hue: 208, reply: 0, think: 0, scale: 1, compact };
}

function clampDpr(): number {
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  return Math.min(2, Math.max(1, dpr));
}

export function syncLightCanvasSize(
  canvas: HTMLCanvasElement,
  compact: boolean,
  cssWidth?: number,
  cssHeight?: number,
): boolean {
  const dpr = clampDpr();
  let width: number;
  let height: number;
  if (compact) {
    // Supersample slightly at exact 5:4 ratio so compact stardust glides cleanly without pixel crawling.
    const unit = Math.max(55, Math.round((55 * dpr) / 5) * 5);
    width = unit;
    height = (unit * 4) / 5;
  } else if (cssWidth && cssHeight && cssWidth > 0 && cssHeight > 0) {
    width = Math.min(880, Math.max(100, Math.round(cssWidth * dpr)));
    height = Math.min(704, Math.max(80, Math.round(cssHeight * dpr)));
  } else {
    width = Math.round(400 * dpr);
    height = Math.round(320 * dpr);
  }
  if (canvas.width === width && canvas.height === height) return false;
  canvas.width = width;
  canvas.height = height;
  return true;
}

/**
 * Advances the orb's phase smoothing and renders one frame. Returns true once a muted (`hold`)
 * orb has fully settled so the frame clock can stop until the phase changes.
 */
export function paintLightFrame(
  renderer: StardustRenderer,
  f: LightFrameState,
  params: StardustParams,
  phase: LightPhase,
  rawLevel: number,
  compact: boolean,
  reduce: boolean,
  ms: number | null,
): boolean {
  const level = Number.isFinite(rawLevel) ? Math.min(1, Math.max(0, rawLevel)) : 0;
  // Resolve voice activity dynamically per frame so call audio meters never re-render React trees.
  const effectivePhase: LightPhase = !reduce && phase === 'ready' && level > 0.02 ? 'user' : phase;
  const thinking = effectivePhase === 'thinking' || effectivePhase === 'connecting';
  const replying = effectivePhase === 'answer';
  const listening = effectivePhase === 'user';
  const muted = effectivePhase === 'hold';
  const waiting = effectivePhase === 'approval';
  const targetHue = replying ? 222 : listening ? 191 : thinking ? 232 : waiting ? 214 : 208;
  const settle = reduce || !f.initialized;
  const dt =
    ms === null || ms === 0 || f.lastClock === null
      ? 0
      : Math.min(80, Math.max(0, ms - f.lastClock));
  f.initialized = true;
  f.lastClock = ms;
  if (!reduce && dt > 0) {
    f.breath += dt * (waiting || replying ? 0.0042 : 0.0028);
    f.t +=
      dt *
      0.001 *
      (muted
        ? 0
        : waiting
          ? 0.34
          : 0.82 - 0.28 * f.approval + f.amp * 1.25 + 0.95 * f.think + 0.35 * f.reply);
  }
  const activeLevel = replying || listening ? level : 0;
  const smooth = (v: number, target: number, tau: number) =>
    settle ? target : target + (v - target) * Math.exp(-dt / tau);
  f.hue = smooth(f.hue, targetHue, replying ? 55 : 95);
  f.amp = smooth(
    f.amp,
    reduce && (replying || listening) ? 0.56 : activeLevel,
    activeLevel > f.amp ? 35 : 130,
  );
  f.think = smooth(f.think, Number(thinking), 105);
  f.approval = smooth(f.approval, Number(waiting), 105);
  f.muting = smooth(f.muting, Number(muted), 115);
  f.reply = smooth(f.reply, Number(replying), 105);

  const size = 1 - 0.17 * f.muting - 0.067 * (f.think + f.approval);
  const breathDepth = waiting || replying ? 0.026 : muted ? 0 : 0.014;
  const breath = !reduce && breathDepth > 0 ? 1 - breathDepth * (1 - Math.cos(f.breath)) : 1;
  params.t = f.t;
  params.amp = f.amp;
  params.hue = f.hue;
  params.reply = f.reply;
  params.think = f.think;
  params.scale = size * breath;
  params.compact = compact;
  renderer.render(params);

  return (
    !reduce &&
    muted &&
    ms !== null &&
    ms > 0 &&
    f.muting >= 0.995 &&
    f.amp <= 0.005 &&
    Math.abs(f.hue - targetHue) <= 0.1
  );
}
