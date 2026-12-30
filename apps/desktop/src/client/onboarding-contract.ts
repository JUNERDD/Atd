import type { OnboardingProgress } from '@atd/agent-contracts';

/** What the welcome guide window can do beyond the settings every window shares. */
export interface OnboardingBridge {
  /** Reads durable progress before the guide mounts; null starts a new guide. */
  getProgress: () => Promise<OnboardingProgress | null>;
  /** Resolves only once progress is saved, before an external permission prompt can restart us. */
  saveProgress: (progress: OnboardingProgress) => Promise<void>;
  /** Records an explicit finish/dismissal, then closes; `summon` shows the panel. */
  close: (summon: boolean) => Promise<void>;
  /** The full-screen intro ended: the guide's window drops to the normal level. */
  settle: () => Promise<void>;
  /**
   * Where the guide's glass surface is (the opening page's or the card's), in CSS pixels from the
   * viewport's top-left, with its corner radius, so the shell lays the window glass under it;
   * `null` hides that glass. Hidden glass fades in, and `null` fades it out, over `fade` seconds;
   * shown glass moves at once.
   */
  surface: (rect: SurfaceRect | null, radius: number, fade: number) => void;
  /**
   * Text selected in the selection step's practice area, with its bounding box in CSS pixels from
   * the viewport's top-left, so the shell shows the real selection toolbar beside it; `null` hides
   * that toolbar (`text` is then empty).
   */
  selection: (rect: SurfaceRect | null, text: string) => void;
  /**
   * Every time the shell shows or hides the panel (as the panel page reports it), so the guide
   * can confirm a hotkey try-out; returns the unsubscribe.
   */
  onPanelVisibility: (listener: (visible: boolean) => void) => () => void;
}

/** A rectangle in CSS pixels from the viewport's top-left. */
export interface SurfaceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
