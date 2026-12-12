// AI Elements Shimmer (Apache-2.0): https://elements.ai-sdk.dev/components/shimmer
// Copyright 2023 Vercel, Inc. Adapted for semantic colors, static elements and a CSS-only
// animation (the `ai-shimmer` class and its keyframes live in `@atd/ui/styles.css`).
import { cn } from '@atd/ui/lib/utils';
import type { CSSProperties, ReactNode } from 'react';
import { memo } from 'react';

export type TextShimmerProps = {
  as?: 'p' | 'span';
  className?: string;
  /** Seconds per sweep. */
  duration?: number;
  /** Band half-width in pixels per character. */
  spread?: number;
} & (
  | { children: string; textLength?: never }
  // A single sweep can span several styled text runs. Size the band from their visible copy.
  | { children: ReactNode; textLength: number }
);

const ShimmerComponent = (props: TextShimmerProps) => {
  const { children, as: Component = 'p', className, duration = 2, spread = 2 } = props;
  const length = props.textLength ?? props.children.length;
  const style: CSSProperties & { '--ai-shimmer-spread': string; '--ai-shimmer-duration': string } =
    {
      '--ai-shimmer-spread': `${length * spread}px`,
      '--ai-shimmer-duration': `${duration}s`,
    };

  return (
    <Component
      data-slot="shimmer"
      className={cn('ai-shimmer relative inline-block', className)}
      style={style}
    >
      {children}
    </Component>
  );
};

export const Shimmer = memo(ShimmerComponent);
