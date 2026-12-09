import { useRef, type ReactNode } from 'react';
import { TabsList } from '@atd/ui/components/tabs';
import { cn } from '@atd/ui/lib/utils';
import { StripNav } from './strip-nav';
import { useStripScroll } from './use-strip-scroll';
import './tab-strip.css';

/** The full fade over a clipped end, from the scroller's edge (`--strip-fade`, tab-strip.css). */
const STRIP_CLEAR_PX = 48;
const TAB = '[role="tab"]';

/** The tab that holds `target`, if any. */
function tabOf(target: EventTarget): HTMLElement | null {
  const tab = target instanceof Element ? target.closest(TAB) : null;
  return tab instanceof HTMLElement ? tab : null;
}

/**
 * A horizontal tab list (`TabsList`, inside `Tabs`) as wide as its tabs, which scrolls sideways
 * once they outgrow the width it is given instead of wrapping or shrinking them. While tabs
 * continue past an end, that end fades and shows ‹ or › (use-strip-scroll.ts); a mouse wheel or a
 * mouse drag scrolls it, and the selected tab is kept clear of the fades when the strip first
 * shows, after a click, and as the keyboard moves between tabs. The strip carries the tab list's
 * wash and shape, so the tabs fade inside it and the track itself never does.
 *
 * A tab selects on the press (Radix `TabsTrigger`), which would choose the tab a drag starts on.
 * While the strip can scroll, a mouse press on a tab is held back and replayed on the click that
 * follows it, so the tab is chosen on release, and not at all when the press became a drag (the
 * strip swallows that click). The keyboard selects as before.
 */
export function TabStrip({
  label,
  variant = 'default',
  className,
  children,
}: {
  /** The tab list's accessible name. */
  label: string;
  /** Visual style of the tab strip (`default` raised capsule or `line` underline). */
  variant?: 'default' | 'line';
  className?: string;
  /** The `TabsTrigger`s. */
  children: ReactNode;
}) {
  const { track, content, edges, settled, motion, page } = useStripScroll({
    clear: STRIP_CLEAR_PX,
    selected: `${TAB}[data-state="active"]`,
  });
  const scrolls = edges.start || edges.end;
  /** The tab whose press waits for its click; set while that click replays the press. */
  const held = useRef<HTMLElement | null>(null);
  const replaying = useRef(false);
  return (
    <div
      className={cn('strip tab-strip', className)}
      data-variant={variant}
      data-clip-start={edges.start || undefined}
      data-clip-end={edges.end || undefined}
      data-settled={settled || undefined}
    >
      {/* `overflow-y-hidden`: `overflow-x` alone makes the y axis scroll too, and each trigger's
          hidden underline (`::after`, 5px below it in the default variant) would then give the list
          a vertical scrollbar; the focus ring stays within the list's padding, and the `line`
          variant aligns its active underline at `bottom: 0` inside the trigger so it stays unclipped. */}
      <TabsList
        ref={track}
        variant={variant}
        aria-label={label}
        className="strip-track scrollbar-none min-w-0 justify-start overflow-x-auto overflow-y-hidden bg-transparent"
        data-dragging={motion === 'drag' || undefined}
        onMouseDownCapture={(event) => {
          if (replaying.current) return;
          held.current = null;
          // A control-click opens the context menu, which Radix leaves alone too.
          if (!scrolls || event.button !== 0 || event.ctrlKey) return;
          const tab = tabOf(event.target);
          if (!tab) return;
          // Skips the trigger's own press handler, and the focus and text selection a drag would
          // otherwise start.
          event.preventDefault();
          held.current = tab;
        }}
        onClick={(event) => {
          const tab = held.current;
          held.current = null;
          if (!tab || tabOf(event.target) !== tab) return;
          replaying.current = true;
          tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          replaying.current = false;
        }}
      >
        <div ref={content} className="tab-strip-content">
          {children}
        </div>
      </TabsList>
      <StripNav edges={edges} page={page} />
    </div>
  );
}
