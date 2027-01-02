import type { PostParams } from '../native-bridge/client';
import { MAX_MENU_HOVER_ROWS } from '../native-bridge/window-calls';
import { clipboardHoverClip } from './clipboard-hover-clip';
import { hoverBounds, hoverFill, menuRowBounds, MENU_ROWS } from './menu-hover';

type Menu = NonNullable<PostParams<'window.menuHover'>['menu']>;
type Tint = NonNullable<Menu['rows'][number]['tint']>;
const colors = new Map<string, Tint | null>();

export const OVERLAY = '[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"]';
// Radix asChild can replace the slot and the tag. Discover controls by semantics,
// including buttons mounted in portals, without a list of feature containers.
const targets = `button, [role="button"], [class~="group/button"], ${MENU_ROWS}`;
const inactive =
  ':disabled,[data-disabled],[aria-disabled="true"],[inert],[hidden],[data-visible="false"]';

function tintFor(color: string) {
  if (!colors.has(color)) colors.set(color, hoverFill(color));
  return colors.get(color);
}

// A native wash lies over the resting button. For a tinted rest state, add
// only the difference. Leave incompatible custom theme colors to WebKit.
function wash(style: CSSStyleDeclaration, expanded: boolean) {
  const color = style.getPropertyValue(expanded ? '--clip-open-fill' : '--clip-hover-fill').trim();
  if (!color) return null;
  const focus = tintFor(color);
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

/** One snapshot for the entire window. Only geometry and sRGB washes cross the bridge. */
export function clipboardHoverRows(observed: Set<HTMLElement>, keyboard: boolean) {
  const items = new Set<HTMLElement>();
  const rows: Menu['rows'] = [];
  let base: Tint | undefined;
  const clip = clipboardHoverClip(observed);
  const popup = [...document.querySelectorAll<HTMLElement>(OVERLAY)].at(-1);
  // The animated surface can briefly slide across the trigger's edge. Measure
  // its placement wrapper instead. The live hit test below still rejects covered controls.
  const placement = popup?.closest('[data-radix-popper-content-wrapper]') ?? popup;
  const overlay = placement?.getBoundingClientRect();
  // Radix hides the background from assistive technology. Keep only the
  // hit-testable trigger, including during menu exit after aria-controls is gone.
  const triggerId = popup?.matches('[role="menu"]') ? popup.getAttribute('aria-labelledby') : null;
  // Only the moving layer's rows are unstable. Keep tracking uncovered controls
  // so opening or closing a menu doesn't switch the whole window to CSS hover.
  const trackPopup = popup && popup.dataset.state !== 'closed' && !moving(popup);

  const selection = '[data-native-clip-hover][aria-pressed="true"]';
  for (const item of document.querySelectorAll<HTMLElement>(keyboard ? selection : targets)) {
    // A menu can block the list without covering its selection. Keep the
    // existing wash in place, but exclude it from pointer and cursor tracking.
    const passive = (keyboard || !!popup) && item.matches(selection);
    const trigger =
      (item.id === triggerId && item.matches('[aria-haspopup="menu"]')) ||
      (item.matches('[role="combobox"]') && item.getAttribute('aria-controls') === popup?.id);
    if (
      item.closest(inactive) ||
      (!passive && !trigger && item.closest('[aria-hidden="true"]')) ||
      item.matches('[role="switch"],[role="checkbox"],[role="radio"],[data-variant="link"]')
    )
      continue;
    const menuItem = item.matches(MENU_ROWS);
    const layer = item.closest(OVERLAY);
    if (!trigger && layer && (layer !== popup || !trackPopup)) continue;
    // Modal portals own the window. Non-modal menus leave the toolbar active.
    if (
      popup &&
      !layer &&
      (popup.matches('[role="alertdialog"],[data-slot="dialog-content"]') ||
        (!passive && item.closest('[data-slot="scroll-area-viewport"]')))
    )
      continue;
    // While content moves, suppress transient WebKit hover (including for
    // recycled rows) without giving AppKit any stale coordinates to paint.
    const scroller = item.closest<HTMLElement>('[data-pointer-scrolling]');
    if (scroller) {
      observed.add(scroller);
      if (!item.matches('[aria-pressed="true"],[aria-expanded="true"]')) items.add(item);
      continue;
    }
    observed.add(item);
    const row = clip(item, menuItem ? menuRowBounds(item) : hoverBounds(item));
    if (!row) continue;
    if (
      overlay &&
      layer !== popup &&
      row.x < overlay.right &&
      row.x + row.width > overlay.left &&
      row.y < overlay.bottom &&
      row.y + row.height > overlay.top
    )
      continue;
    const style = getComputedStyle(item);
    if (
      (!passive && style.pointerEvents === 'none') ||
      style.visibility !== 'visible' ||
      style.opacity === '0'
    )
      continue;
    const toast = item.closest('.app-toast');
    if (toast && moving(toast)) continue;
    // A toast, sheet or another control can cover an otherwise visible box.
    const hit = document.elementFromPoint(row.x + row.width / 2, row.y + row.height / 2);
    if (
      !item.contains(hit) &&
      !(row.mask?.cutouts.length && hit?.closest('.overlay-footer > *')) &&
      !(passive && (hit === document.documentElement || hit === document.body))
    )
      continue;
    const selected = !menuItem && item.matches('[aria-pressed="true"]');
    // Only promote an existing native hover to native selection. A row that
    // scrolled or just mounted must move its fill with WebKit's content.
    const webSelection = selected && !item.hasAttribute('data-native-clip-hover');
    const expanded = !menuItem && !selected && item.matches('[aria-expanded="true"]');
    const fill = wash(style, expanded);
    if (!fill) continue;
    const tint = webSelection ? { ...fill, alpha: 0 } : fill;
    base ??= tint;
    rows.push({
      ...row,
      selected,
      ...(passive && { passive }),
      ...(expanded && { expanded }),
      ...(tint !== base && { tint }),
    });
    if (!webSelection) items.add(item);
    if (rows.length === MAX_MENU_HOVER_ROWS) break;
  }
  return { items, menu: base ? { rows, ...base } : null };
}

function moving(surface: Element) {
  return surface.getAnimations().some((animation) => animation.playState === 'running');
}
