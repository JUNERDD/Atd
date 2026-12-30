import type { NativeBridge, PostParams } from '../native-bridge/client';
import { MAX_MENU_HOVER_ROWS } from '../native-bridge/window-calls';

type Menu = NonNullable<PostParams<'window.menuHover'>['menu']>;

// Only flat lists with a common neutral focus background. Submenu grace areas and commands
// with a separate text input keep their component's own highlighting.
const SURFACE = '.model-picker, [role="menu"], [role="listbox"]';
const ROW =
  '.menu-hit-area:enabled, [role^="menuitem"]:not([data-disabled]), [data-slot="select-item"]:not([data-disabled])';

function rowBounds(item: HTMLElement) {
  const { x, y, width, height } = item.getBoundingClientRect();
  const radius = parseFloat(getComputedStyle(item).borderTopLeftRadius);
  const hit = getComputedStyle(item, '::before');
  return {
    x,
    y,
    width,
    height,
    radius,
    above: Math.max(0, -parseFloat(hit.top)),
    below: Math.max(0, -parseFloat(hit.bottom)),
  };
}

// WebKit can serialize a resolved color-mix in several color spaces. Ask the browser for its
// sRGB bytes once per menu, keeping the shell independent of the theme and its token syntax.
function menuFill(item: HTMLElement) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = getComputedStyle(item).backgroundColor;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue, opacity] = context.getImageData(0, 0, 1, 1).data;
  if (!opacity || opacity === 255 || red === undefined || green === undefined || blue === undefined)
    return null;
  return { red, green, blue, alpha: opacity / 255 };
}

function visibleRow(row: Menu['rows'][number], bounds: DOMRect) {
  return (
    Object.values(row).every(Number.isFinite) &&
    row.width > 0 &&
    row.height > 0 &&
    row.x >= Math.max(0, bounds.left) &&
    row.x + row.width <= Math.min(innerWidth, bounds.right) &&
    row.y >= Math.max(0, bounds.top) &&
    row.y + row.height <= Math.min(innerHeight, bounds.bottom)
  );
}

/**
 * Transfer just the hover fill after the component has accepted an actual mouse move. Focus,
 * keyboard navigation, clicks and accessibility always stay with the page. Between rows the
 * shell needs no further messages, even when WebKit coalesces multiple moves into one.
 */
export function installMenuHover(bridge: NativeBridge) {
  let active: { surface: HTMLElement; items: HTMLElement[]; rows: Menu['rows'] } | null = null;
  const mutations = new MutationObserver(clear);
  const resize = new ResizeObserver(() => {
    if (!active) return;
    const { items, rows } = active;
    for (const [index, item] of items.entries()) {
      const rect = item.getBoundingClientRect();
      const row = rows[index];
      if (
        !row ||
        rect.x !== row.x ||
        rect.y !== row.y ||
        rect.width !== row.width ||
        rect.height !== row.height
      ) {
        clear();
        return;
      }
    }
  });

  function clear() {
    if (!active) return;
    mutations.disconnect();
    resize.disconnect();
    for (const item of active.items) delete item.dataset.nativeMenuHover;
    active = null;
    bridge.post('window.menuHover', { menu: null });
  }

  function move(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || event.buttons || !(event.target instanceof Element))
      return;
    if (active?.surface.contains(event.target)) return;
    if (active) clear();
    const focused = document.activeElement;
    if (
      !(focused instanceof HTMLElement) ||
      focused === document.body ||
      !focused.contains(event.target) ||
      !focused.matches(ROW)
    )
      return;
    const surface = focused.closest<HTMLElement>(SURFACE);
    if (!surface?.classList.contains('surface-glass') || surface.dataset.state !== 'open') return;
    if (surface.getAnimations().some((animation) => animation.playState === 'running')) return;
    if (surface.querySelector('[aria-haspopup="menu"], [data-variant="destructive"]')) return;
    const items = [...surface.querySelectorAll<HTMLElement>(ROW)];
    if (items.length < 2 || items.length > MAX_MENU_HOVER_ROWS) return;
    // A clipped or scrolling menu keeps the page's own hit testing and clipping.
    const bounds = surface.getBoundingClientRect();
    const rows = items.map(rowBounds);
    if (!rows.every((row) => visibleRow(row, bounds))) return;
    const fill = menuFill(focused);
    if (!fill) return;
    active = { surface, items, rows };
    for (const item of items) {
      item.dataset.nativeMenuHover = '';
      resize.observe(item);
    }
    bridge.post('window.menuHover', { menu: { rows, ...fill } });
    resize.observe(surface);
    mutations.observe(surface.parentElement ?? surface, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'data-disabled', 'data-state', 'hidden', 'class', 'style'],
    });
    mutations.observe(document.body, { childList: true });
    mutations.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-window-visible'],
    });
  }

  window.addEventListener('pointermove', move, { passive: true });
  window.addEventListener('keydown', clear, true);
  window.addEventListener('pointerdown', clear, true);
  window.addEventListener('scroll', clear, true);
  window.addEventListener('resize', clear);
  window.addEventListener('blur', clear);
  window.addEventListener('pagehide', clear);
}
