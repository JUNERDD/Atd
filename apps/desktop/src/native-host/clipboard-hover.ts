import { createPointerGate } from '@atd/ui/lib/pointer-gate';
import type { NativeBridge } from '../native-bridge/client';
import { onWindowVisible } from '../window-state';
import { clipboardHoverRows, OVERLAY } from './clipboard-hover-rows';

/** AppKit tracks one map of the window's visible buttons between layout changes.
 * WebKit keeps focus, activation, keyboard navigation and unsupported styles. */
export function installClipboardHover(bridge: NativeBridge) {
  let observed = new Set<HTMLElement>();
  let tracked = new Set<HTMLElement>();
  let signature = '';
  let frame = 0;
  let keyboard = false;
  const gate = createPointerGate();
  const visible = () => document.documentElement.dataset.windowVisible === 'true';

  function clear() {
    if (!signature) return;
    for (const item of tracked) delete item.dataset.nativeClipHover;
    tracked.clear();
    signature = '';
    bridge.post('window.menuHover', { menu: null });
  }

  function publish() {
    frame = 0;
    if (!visible() || keyboard) return clear();
    // Observe the live controls and their layout ancestors, including portals.
    // Keep subscriptions across paints so ResizeObserver cannot schedule itself.
    const next = new Set<HTMLElement>();
    const result = clipboardHoverRows(next);
    for (const element of observed) if (!next.has(element)) resize.unobserve(element);
    for (const element of next) if (!observed.has(element)) resize.observe(element);
    observed = next;
    if (!result) return clear();
    const { items, menu } = result;
    for (const item of tracked) if (!items.has(item)) delete item.dataset.nativeClipHover;
    for (const item of items) if (!tracked.has(item)) item.dataset.nativeClipHover = '';
    tracked = items;
    const key = JSON.stringify(menu);
    if (key === signature) return;
    signature = key;
    bridge.post('window.menuHover', { menu });
  }

  function schedule() {
    if (!keyboard && visible() && !frame) frame = requestAnimationFrame(publish);
  }
  function suspend() {
    cancelAnimationFrame(frame);
    frame = 0;
    clear();
  }

  const resize = new ResizeObserver(schedule);
  const changes = new MutationObserver((records) => {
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
    suspend();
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
    keyboard = true;
    suspend();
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
  window.addEventListener('pointerdown', resume, true);
  window.addEventListener(
    'pointermove',
    (event) => {
      if (keyboard && gate.allowMove(event)) resume();
    },
    { passive: true },
  );
  window.addEventListener(
    'scroll',
    (event) => {
      if (!(event.target instanceof HTMLElement && observed.has(event.target))) return;
      // Never paint old coordinates on a moving surface. Restore after a quiet frame.
      suspend();
      frame = requestAnimationFrame(() => {
        frame = 0;
        schedule();
      });
    },
    true,
  );
  schedule();
}
