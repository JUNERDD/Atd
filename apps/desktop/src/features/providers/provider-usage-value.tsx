import { useState } from 'react';
import type { UsageLevel } from './provider-usage-format';

type ValueMotion = 'enter' | 'tick';

/**
 * One usage number in a slot whose width does not depend on it: a muted "–" until a read returns
 * it, then the value in its level's color. A first arrival fades in and a changed value ticks
 * (the styles skip both under reduced motion); a value already present when the slot mounts, such
 * as a cached read, shows without motion.
 */
export function UsageValue({
  text,
  level,
  className,
  wide = false,
}: {
  text: string | null;
  level?: UsageLevel | undefined;
  className: string;
  /** A balance needs a wider slot than a percentage. */
  wide?: boolean;
}) {
  const [shown, setShown] = useState(text);
  const [motion, setMotion] = useState<ValueMotion | undefined>(undefined);
  if (text !== shown) {
    setShown(text);
    setMotion(text === null ? undefined : shown === null ? 'enter' : 'tick');
  }
  return (
    // A new key remounts the span, so its animation runs again for every changed value.
    <span
      key={text ?? ''}
      className={className}
      data-wide={wide || undefined}
      data-empty={text === null || undefined}
      data-level={text === null ? undefined : level}
      data-motion={text === null ? undefined : motion}
    >
      {text ?? '–'}
    </span>
  );
}
