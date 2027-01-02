import { useLayoutEffect, useRef, useState } from 'react';
import { animate, cubicBezier, interpolate } from 'motion';
import { useReducedMotion } from 'motion/react';
import { brandLoaderOrbit } from '../../components/brand-loader-orbit';

const reveal = cubicBezier(0.37, 0, 0.63, 1);
const fade = cubicBezier(0.25, 0, 0.25, 1);

const times = brandLoaderOrbit.map((sample) => sample.time);
const angles = brandLoaderOrbit.map((sample) => sample.angle);
const cycle = times.at(-1)!;
const angleAt = interpolate(times, angles);
const timeAt = interpolate(angles, times);
const frames = brandLoaderOrbit.map(({ time, angle }) => ({
  offset: time / cycle,
  '--clip-angle': `${angle}deg`,
}));

// Degrees per millisecond on the panel's current linear segment.
function velocityAt(time: number) {
  const i = times.findIndex((end) => end > time % cycle);
  return (angles[i]! - angles[i - 1]!) / (times[i]! - times[i - 1]!);
}

function landOnFace(loop: Animation, speed: number) {
  const start = Number(loop.currentTime);
  loop.pause();
  // WebKit applies pause on the next tick. Hold this frame to avoid a rewind.
  loop.currentTime = start;
  const time = start % cycle;
  // Match the generated precision. The inverse lookup at a resting 900°
  // can return 900.0000000000001°, which would add a whole extra half-turn.
  const angle = Number(angleAt(time).toFixed(5));
  const face = Math.ceil(angle / 180) * 180;
  const arc = face - angle;
  const velocity = velocityAt(time) * speed;
  // Slow the angle directly, even on the accelerating part of the panel curve.
  // Bound the coast time when a new search stops during a slow restart.
  const travel = velocity > 0 ? Math.min(arc / velocity, 1600) : 0;
  const duration = travel + Math.min(travel, 240);
  // This exponent matches the incoming angular speed and reaches zero at the face.
  const power = travel > 0 ? duration / travel : 1;
  return {
    duration,
    advance(elapsed: number) {
      if (elapsed >= duration) {
        loop.currentTime = start - time + timeAt(face);
        return 0;
      }
      const left = 1 - elapsed / duration;
      const position = timeAt(face - arc * left ** power);
      loop.currentTime = start - time + position;
      // Convert the remaining angular velocity back to playback rate for re-entry.
      return ((arc / travel) * left ** (power - 1)) / velocityAt(position);
    },
  };
}

export function useSearchMotion(pending: boolean) {
  const icon = useRef<HTMLSpanElement>(null);
  const orbit = useRef<Animation | null>(null);
  const motion = useRef({ visibility: 0, tilt: 0, speed: 1 });
  const [turning, setTurning] = useState(false);
  const reduced = useReducedMotion();

  useLayoutEffect(() => {
    if (!turning || reduced) return;
    const loop = icon.current!.animate(frames, { duration: cycle, iterations: Infinity });
    orbit.current = loop;
    return () => {
      loop.cancel();
      orbit.current = null;
    };
  }, [turning, reduced]);

  useLayoutEffect(() => {
    if (!turning) {
      if (!pending) return;
      const timer = window.setTimeout(() => setTurning(true), 150);
      return () => window.clearTimeout(timer);
    }
    const element = icon.current!;
    const loop = orbit.current;
    const state = motion.current;
    const { visibility, tilt, speed } = state;
    const landing = !pending && loop ? landOnFace(loop, speed) : null;
    if (pending && loop?.playState === 'paused') {
      loop.playbackRate = speed;
      loop.play();
    }
    const duration = landing ? Math.max(240, landing.duration) : 360;
    const fadeDuration = Math.min(480, duration);
    const transition = animate(0, duration, {
      duration: duration / 1000,
      startTime: Number(document.timeline.currentTime),
      ease: 'linear',
      onUpdate: (elapsed) => {
        if (!pending) {
          if (landing) state.speed = landing.advance(elapsed);
          state.visibility = visibility * (1 - fade(Math.min(1, elapsed / fadeDuration)));
        } else {
          const progress = reveal(elapsed / duration);
          state.visibility = visibility + (1 - visibility) * progress;
          state.tilt = tilt + (1 - tilt) * progress;
          element.style.setProperty('--clip-tilt', String(state.tilt));
          if (speed !== 1) {
            state.speed = speed + (1 - speed) * progress;
            loop?.updatePlaybackRate(state.speed);
          }
        }
        element.style.setProperty('--clip-focus', String(state.visibility));
      },
      onComplete: () => {
        if (pending) return;
        state.tilt = 0;
        state.speed = 1;
        element.style.removeProperty('--clip-tilt');
        setTurning(false);
      },
    });
    return () => transition.stop();
  }, [pending, turning]);
  return { icon, turning };
}
