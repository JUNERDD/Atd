import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useReducedMotion } from 'motion/react';
import { Button } from '@atd/ui/components/button';
import { useVisibleFrameClock } from '../../components/use-shader-clock';
import type { VoicePhase } from '../../client/voice-contract';
import './wave.css';

type Meter = { phase: VoicePhase; level: number };
const pitch = 3.65;

function paint(canvas: HTMLCanvasElement, seconds: number, strength: number, playback: boolean) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const width = canvas.width / 2;
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  ctx.clearRect(0, 0, width, 26);
  ctx.fillStyle = getComputedStyle(canvas).color;
  const count = Math.floor(width / pitch);
  const edge = (width - (count - 1) * pitch) / 2;
  const { cos, sin, exp, PI } = Math;
  const drive = strength * (0.76 + 0.15 * sin(4.1 * seconds) + 0.09 * cos(6.4 * seconds));
  for (let i = 0; i < count; i++) {
    const p = (i + 0.5) / count;
    const t = 2 * PI * p;
    const main = 1.33 * sin(t * 1.73 - seconds * 3.9) + 0.82 * sin(t * 3.24 - seconds * 6.25);
    const overtones = 0.52 * cos(t * 5.2 + seconds * 4.4) + 0.18 * sin(t * 8.7 - seconds * 4);
    const y = drive * Math.min(1, sin(p * PI) * 2.95) * (main + overtones);
    const light = playback
      ? 0.24 + 0.84 * (0.5 + 0.5 * cos(2 * PI * (Math.abs(2 * p - 1) - seconds / 1.12))) ** 3
      : 0.84 + 0.19 * cos(t * 1.73 - seconds * 3.9);
    for (let row = -3; row <= 3; row++) {
      const distance = (row - y) ** 2;
      const intensity = exp(-1.5 * distance);
      const glow = exp(-0.39 * distance);
      ctx.globalAlpha = Math.min(
        1,
        0.07 - 0.015 * Math.abs(row) + light * (0.93 * intensity + 0.25 * glow),
      );
      ctx.beginPath();
      ctx.arc(edge + i * pitch, 13 + row * pitch, 1.01 + 0.38 * intensity, 0, 2 * PI);
      ctx.fill();
    }
  }
}

/** Playback may use an OS voice with no meter. Its pulse stays on the center row. */
export function VoiceMeter({ phase, level }: Meter) {
  const ref = useRef<HTMLCanvasElement>(null);
  const previous = useRef({ level: 0, ms: 0 });
  const reduce = useReducedMotion();
  const playback = phase === 'speaking';
  const recording = phase === 'listening';
  const run = !reduce && (recording || playback);
  useVisibleFrameClock(ref, 0, run, 1000 / 30, 0, (canvas, ms) => {
    if (!run) return;
    const target = recording ? level : 0;
    const frame = previous.current;
    const tau = target > frame.level ? 38 : 88;
    frame.level =
      ms === 0 ? target : target + (frame.level - target) * Math.exp((frame.ms - ms) / tau);
    frame.ms = ms;
    paint(canvas, ms / 1000, frame.level, playback);
  });
  useLayoutEffect(() => {
    if (!run && ref.current) paint(ref.current, 0.72, 0, playback);
  }, [run, playback]);
  return (
    <canvas
      ref={ref}
      className="voice-dots"
      width={playback ? 64 : 224}
      height={52}
      aria-hidden="true"
    />
  );
}

export function VoiceWave({
  phase,
  level,
  seconds,
  control,
}: Meter & {
  seconds: number;
  control: (action: 'resume' | 'pause') => void;
}) {
  const { t } = useTranslation('voice');
  const paused = phase === 'paused';
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="voice-wave px-0"
        aria-pressed={paused}
        aria-label={paused ? t('settings.resume') : t('settings.pause')}
        disabled={!paused && phase !== 'listening'}
        onClick={() => control(paused ? 'resume' : 'pause')}
      >
        <VoiceMeter phase={phase} level={level} />
        <span aria-hidden="true">{t('settings.resume')}</span>
      </Button>
      <Elapsed seconds={seconds} className="text-xs text-muted-foreground tabular-nums" />
    </>
  );
}

export function Elapsed({ seconds, className }: { seconds: number; className: string }) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    <time className={className} dateTime={`PT${seconds}S`}>
      {pad(Math.floor(seconds / 60))}:{pad(seconds % 60)}
    </time>
  );
}
