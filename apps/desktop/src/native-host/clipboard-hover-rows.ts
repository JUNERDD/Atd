import type { PostParams } from '../native-bridge/client';
import { MAX_MENU_HOVER_ROWS } from '../native-bridge/window-calls';
import { hoverBounds, hoverFill, menuRowBounds, MENU_ROWS, visibleRow } from './menu-hover';

type Menu = NonNullable<PostParams<'window.menuHover'>['menu']>;
type Tint = NonNullable<Menu['rows'][number]['tint']>;
const colors = new Map<string, Tint | null>();

export const OVERLAY = '[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"]';
// Radix asChild can replace the slot and the tag. Discover controls by semantics,
// including buttons mounted in portals, without a list of feature containers.
const targets = `button, [role="button"], [class~="group/button"], ${MENU_ROWS}`;
const inactive =
  ':disabled,[data-disabled],[aria-disabled="true"],[inert],[hidden],[aria-hidden="true"],[data-visible="false"]';

function tintFor(color: string) {
  if (!colors.has(color)) colors.set(color, hoverFill(color));
  return colors.get(color);
}

// A native wash lies over the resting button. For a tinted rest state, add
// only the difference. Leave incompatible custom theme colors to WebKit.
function wash(style: CSSStyleDeclaration) {
  const focus = tintFor(style.getPropertyValue('--clip-hover-fill').trim());
  const rest = style.getPropertyValue('--clip-hover-rest').trim();
  if (!rest || !focus) return focus;
  const base = tintFor(rest);
  if (
    !base ||
    base.red !== focus.red ||
    base.blue !== focus.blue ||
    base.green !== focus.green ||
    base.alpha >= focus.alpha
  )
    return null;
  return { ...focus, alpha: (focus.alpha - base.alpha) / (1 - base.alpha) };
}

// Nested ScrollAreas can each clip a control. Respect the overlay footer and
// the actual fade on each edge, even with scroll-padding set to auto.
function clip(parent: HTMLElement, bounds: DOMRect) {
  const style = getComputedStyle(parent);
  const x = style.overflowX !== 'visible';
  const y = style.overflowY !== 'visible';
  if (!x && !y) return bounds;
  const rect = parent.getBoundingClientRect();
  const fade = parseFloat(style.getPropertyValue('--scroll-shadow-size')) || 0;
  const top = parent.dataset.topScroll ? fade : 0;
  const bottom = Math.max(
    parent.dataset.bottomScroll ? fade : 0,
    parseFloat(style.scrollPaddingBottom) || 0,
  );
  const left = x ? Math.max(rect.left, bounds.left) : bounds.left;
  const right = x ? Math.min(rect.right, bounds.right) : bounds.right;
  const start = y ? Math.max(rect.top + top, bounds.top) : bounds.top;
  const end = y ? Math.min(rect.bottom - bottom, bounds.bottom) : bounds.bottom;
  return new DOMRect(left, start, Math.max(0, right - left), Math.max(0, end - start));
}

/** One snapshot for the entire window. Only geometry and sRGB washes cross the bridge. */
export function clipboardHoverRows(observed: Set<HTMLElement>) {
  const items = new Set<HTMLElement>();
  const rows: Menu['rows'] = [];
  let base: Tint | undefined;
  const panel = new DOMRect(0, 0, innerWidth, innerHeight);
  const clips = new Map<HTMLElement, DOMRect>();
  function bounds(parent: HTMLElement | null): DOMRect {
    if (!parent || parent === document.body) return panel;
    const cached = clips.get(parent);
    if (cached) return cached;
    observed.add(parent);
    const rect = clip(parent, bounds(parent.parentElement));
    clips.set(parent, rect);
    return rect;
  }

  const popup = [...document.querySelectorAll<HTMLElement>(OVERLAY)].at(-1);
  const overlay = popup?.getBoundingClientRect();
  if (popup && (popup.dataset.state === 'closed' || moving(popup))) return null;

  for (const item of document.querySelectorAll<HTMLElement>(targets)) {
    if (
      item.closest(inactive) ||
      item.matches('[role="switch"],[role="checkbox"],[role="radio"],[data-variant="link"]')
    )
      continue;
    const menuItem = item.matches(MENU_ROWS);
    const layer = item.closest(OVERLAY);
    if (layer && layer !== popup) continue;
    // Modal portals own the window. Non-modal menus leave the toolbar active.
    if (
      popup &&
      !layer &&
      (popup.matches('[role="alertdialog"],[data-slot="dialog-content"]') ||
        item.closest('[data-slot="scroll-area-viewport"]'))
    )
      continue;
    observed.add(item);
    const limit = bounds(item.parentElement);
    const row = menuItem ? menuRowBounds(item) : hoverBounds(item);
    if (!visibleRow(row, limit)) continue;
    if (
      overlay &&
      !layer &&
      row.x < overlay.right &&
      row.x + row.width > overlay.left &&
      row.y < overlay.bottom &&
      row.y + row.height > overlay.top
    )
      continue;
    const style = getComputedStyle(item);
    if (style.pointerEvents === 'none' || style.visibility !== 'visible' || style.opacity === '0')
      continue;
    const toast = item.closest('.app-toast');
    if (toast && moving(toast)) continue;
    // A toast, sheet or another control can cover an otherwise visible box.
    if (!item.contains(document.elementFromPoint(row.x + row.width / 2, row.y + row.height / 2)))
      continue;
    const tint = wash(style);
    if (!tint) continue;
    base ??= tint;
    const selected = !menuItem && item.matches('[aria-pressed="true"], [aria-expanded="true"]');
    rows.push({ ...row, selected, ...(tint !== base && { tint }) });
    items.add(item);
    if (rows.length === MAX_MENU_HOVER_ROWS) break;
  }
  return base ? { items, menu: { rows, ...base } } : null;
}

function moving(surface: Element) {
  return surface.getAnimations().some((animation) => animation.playState === 'running');
}
