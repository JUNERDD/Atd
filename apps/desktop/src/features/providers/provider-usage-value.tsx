import { useState } from 'react';
import NumberFlow from '@number-flow/react';
import type { UsageLevel, UsageNumber } from './provider-usage-format';

/**
 * One usage number in a slot whose width does not depend on it: a muted "–" until a read returns
 * it, then the value in its level's color. A value already present when the slot mounts, such as
 * a cached read, shows without motion, and one arriving in an empty slot fades in. A later read
 * that changes it rolls only the digits that changed, upward for more use and downward for less,
 * so it reads as the same quantity moving rather than new content. A slot that empties again (a
 * replaced credential) fades its next number in, because that number does not continue the last.
 * NumberFlow skips the roll under reduced motion, and the styles skip the fade.
 */
export function UsageValue({
  number,
  level,
  className,
  wide = false,
}: {
  number: UsageNumber | null;
  level?: UsageLevel | undefined;
  className: string;
  /** A balance needs a wider slot than a percentage. */
  wide?: boolean;
}) {
  const present = number !== null;
  const [wasPresent, setWasPresent] = useState(present);
  const [entering, setEntering] = useState(false);
  if (present !== wasPresent) {
    setWasPresent(present);
    setEntering(present);
  }
  return (
    <span
      className={className}
      data-wide={wide || undefined}
      data-empty={!present || undefined}
      data-level={present ? level : undefined}
      data-motion={entering ? 'enter' : undefined}
    >
      {number ? <NumberFlow {...number} /> : '–'}
    </span>
  );
}
