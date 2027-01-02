import { createPointerGate } from '@atd/ui/lib/pointer-gate';
import type { NativeBridge } from '../native-bridge/client';
import { onWindowVisible } from '../window-state';
import { clipboardHoverRows, OVERLAY } from './clipboard-hover-rows';

// Momentum can pause for several frames between one-pixel steps. When the
// mouse is moving too, only wait long enough to rule out continuous scrolling.
const SCROLL_IDLE_MS = 90;
const POINTER_MOVE_IDLE_MS = 40;
// A final pixel of rubber-band motion can arrive after hover has resumed.
// Bound the total drift from rest so a slow scroll still suspends hover.
const SETTLED_DRIFT_PX = 2;

/** AppKit tracks one map of the window's visible buttons between layout changes.
 * WebKit keeps focus, activation, keyboard navigation and unsupported styles. */
export function installClipboardHover(bridge: NativeBridge) {
  let observed = new Set<HTMLElement>();
  let tracked = new Set<HTMLElement>();
  const scrolling = new Map<HTMLElement, { timer: number; lastScroll: number }>();
  const settledOffsets = new WeakMap<HTMLElement, { top: number; left: number }>();
  let signature = '';
  let frame = 0;
  let keyboard = false;
  const gate = createPointerGate();
  const visible = () => document.documentElement.dataset.windowVisible === 'true';

  function rememberPosition(node: HTMLElement) {
    settledOffsets.set(node, { top: node.scrollTop, left: node.scrollLeft });
  }

  function clear() {
    for (const item of tracked) delete item.dataset.nativeClipHover;
    tracked.clear();
    if (!signature) return;
    signature = '';
    bridge.post('window.menuHover', { menu: null });
  }

  function publish() {
    frame = 0;
    if (!visible()) return clear();
    // Observe the live controls and their layout ancestors, including portals.
    // Keep subscriptions across paints so ResizeObserver cannot schedule itself.
    const next = new Set<HTMLElement>();
    const { items, menu } = clipboardHoverRows(next, keyboard);
    for (const element of observed) if (!next.has(element)) resize.unobserve(element);
    for (const element of next) if (!observed.has(element)) resize.observe(element);
    observed = next;
    for (const item of tracked) if (!items.has(item)) delete item.dataset.nativeClipHover;
    for (const item of items) if (!tracked.has(item)) item.dataset.nativeClipHover = '';
    tracked = items;
    const key = menu ? JSON.stringify(menu) : '';
    if (key === signature) return;
    signature = key;
    bridge.post('window.menuHover', { menu });
  }

  function schedule() {
    if ((!keyboard || tracked.size) && visible() && !frame) frame = requestAnimationFrame(publish);
  }

  const resize = new ResizeObserver(schedule);
  const changes = new MutationObserver((records) => {
    // Send selection and trigger changes in the same turn as the new content.
    if (
      !keyboard &&
      visible() &&
      records.some(
        ({ attributeName }) =>
          attributeName === 'aria-expanded' || attributeName === 'aria-pressed',
      )
    ) {
      cancelAnimationFrame(frame);
      publish();
      // Only a selected row already in the new map can acknowledge its own
      // scroll into view. A jump to an unmounted row still needs to settle.
      for (const { attributeName, target } of records) {
        if (attributeName !== 'aria-pressed' || !(target instanceof HTMLElement)) continue;
        if (target.ariaPressed !== 'true' || !tracked.has(target)) continue;
        const node = target.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
        if (node) rememberPosition(node);
      }
      return;
    }
    for (const record of records) {
      // Reflections follow the mouse. They never change the hit box.
      if (
        record.attributeName === 'style' &&
        record.target instanceof Element &&
        record.target.matches('.glass-interactive')
      )
        continue;
      schedule();
      break;
    }
  });
  // Ignore transient pointer state and glass reflections. Only geometry and
  // availability changes can affect the native hit map.
  changes.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    characterData: true,
    attributeFilter: [
      'class',
      'style',
      'hidden',
      'inert',
      'disabled',
      'aria-disabled',
      'aria-hidden',
      'role',
      'data-variant',
      'data-visible',
      'aria-pressed',
      'aria-expanded',
      'data-disabled',
      'data-top-scroll',
      'data-bottom-scroll',
      'data-state',
    ],
  });
  changes.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style', 'data-reduced-transparency'],
  });
  function detach() {
    cancelAnimationFrame(frame);
    frame = 0;
    clear();
    for (const [node, { timer }] of scrolling) {
      clearTimeout(timer);
      delete node.dataset.pointerScrolling;
    }
    scrolling.clear();
    resize.disconnect();
    observed.clear();
    keyboard = false;
  }
  onWindowVisible(() => (visible() ? schedule() : detach()));
  window.addEventListener('pagehide', detach);
  window.addEventListener('resize', schedule);
  window.addEventListener('animationstart', schedule, true);
  window.addEventListener('animationend', schedule, true);
  window.addEventListener('animationcancel', schedule, true);
  window.addEventListener(
    'transitionend',
    (event) => {
      if (['scale', 'transform', 'translate', 'opacity'].includes(event.propertyName)) schedule();
    },
    true,
  );

  // A keyboard-opened menu and the command picker's drill-in have an initial
  // focus of their own. A stationary pointer must not override that choice.
  function lock() {
    gate.lock();
    if (keyboard) return;
    keyboard = true;
    cancelAnimationFrame(frame);
    publish();
  }
  window.addEventListener(
    'keydown',
    (event) => {
      if (
        document.querySelector(OVERLAY) ||
        (event.metaKey && event.key.toLowerCase() === 'k') ||
        (event.target instanceof Element && event.target.closest('[aria-haspopup]'))
      )
        lock();
    },
    true,
  );
  window.addEventListener('focusin', (event) => {
    const item = event.target;
    if (
      item instanceof Element &&
      item.matches('[data-root-item], [data-checked], [role="menuitemradio"]') &&
      item.closest(OVERLAY) &&
      !item.hasAttribute('data-native-clip-hover') &&
      item.matches(':focus-visible')
    )
      lock();
  });
  function resume() {
    if (!keyboard) return;
    keyboard = false;
    schedule();
  }
  function settle(node: HTMLElement) {
    clearTimeout(scrolling.get(node)?.timer);
    scrolling.delete(node);
    delete node.dataset.pointerScrolling;
    rememberPosition(node);
    cancelAnimationFrame(frame);
    publish();
  }
  window.addEventListener(
    'pointerdown',
    (event) => {
      resume();
      if (event.target instanceof Element) {
        const node = event.target.closest<HTMLElement>('[data-pointer-scrolling]');
        if (node) settle(node);
      }
    },
    true,
  );
  window.addEventListener(
    'pointermove',
    (event) => {
      if (keyboard && gate.allowMove(event)) resume();
      if (!scrolling.size || event.pointerType !== 'mouse' || event.buttons) return;
      // WebKit can send pointer events under a stationary cursor as rows move.
      if ((!event.movementX && !event.movementY) || !(event.target instanceof Element)) return;
      const node = event.target.closest<HTMLElement>('[data-pointer-scrolling]');
      if (!node) return;
      const pending = scrolling.get(node);
      if (pending && event.timeStamp - pending.lastScroll >= POINTER_MOVE_IDLE_MS) settle(node);
    },
    { passive: true },
  );
  window.addEventListener(
    'scroll',
    (event) => {
      const node = event.target;
      if (!(node instanceof HTMLElement) || !visible()) return;
      const pending = scrolling.get(node);
      if (!pending && !observed.has(node)) return;
      const rest = settledOffsets.get(node);
      if (
        !pending &&
        rest &&
        Math.abs(node.scrollTop - rest.top) <= SETTLED_DRIFT_PX &&
        Math.abs(node.scrollLeft - rest.left) <= SETTLED_DRIFT_PX
      ) {
        // Re-hit-test the shifted rows in one update. Clearing the map first
        // would flash the arrow even when the same control is still under it.
        cancelAnimationFrame(frame);
        publish();
        return;
      }
      settledOffsets.delete(node);
      clearTimeout(pending?.timer);
      scrolling.set(node, {
        timer: window.setTimeout(() => settle(node), SCROLL_IDLE_MS),
        lastScroll: event.timeStamp,
      });
      if (pending) return;
      // Keep every other viewport and the fixed toolbar live. WebKit scrolls
      // the selection with its row, but its :hover can still name the old row.
      node.dataset.pointerScrolling = '';
      cancelAnimationFrame(frame);
      publish();
    },
    true,
  );
  schedule();
}
