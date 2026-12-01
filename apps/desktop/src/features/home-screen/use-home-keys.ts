import { useState, type KeyboardEvent } from 'react';
import { isComposingKey } from '@atd/ui/lib/ime';
import { focusPanelInput } from '../agent/use-panel-window';
import type { ComposerLeave } from '../composer-editor/use-composer-editor';

/** A task card's open button (`ActiveSessions`); every card is a stop. */
const CARD = '[data-home-nav]';
/** A launch row item (`LaunchRow`); the row is one stop, its current roving item. */
const LAUNCH = '[data-home-pill]';

function reachable(element: HTMLElement): boolean {
  return (
    element.getClientRects().length > 0 &&
    !element.matches(':disabled') &&
    !element.closest('[inert]')
  );
}

/**
 * The home's stops above the composer, in page order: every card's open button, then the launch
 * row as its current item. Radix marks no item current until the row was first focused; its first
 * item stands in until then, as the row's own Tab stop would pick it.
 */
function stops(root: HTMLElement): HTMLElement[] {
  const cards = [...root.querySelectorAll<HTMLElement>(CARD)].filter(reachable);
  const items = [...root.querySelectorAll<HTMLElement>(LAUNCH)].filter(reachable);
  const current = items.find((item) => item.getAttribute('tabindex') === '0') ?? items[0];
  return current ? [...cards, current] : cards;
}

/**
 * Focuses the stop one step from `from` (null: the composer, which follows the last stop); false
 * when the sequence ends there.
 */
function step(root: HTMLElement, from: HTMLElement | null, direction: -1 | 1): boolean {
  const list = stops(root);
  const index =
    from === null ? list.length : from.matches(LAUNCH) ? list.length - 1 : list.indexOf(from);
  if (index < 0) return false;
  const next = index + direction;
  if (next === list.length) {
    focusPanelInput();
    return true;
  }
  const target = list[next];
  target?.focus();
  return target !== undefined;
}

/**
 * The home's own keys, on its root: ↑/↓ on a card or the launch row move along one vertical
 * sequence (the cards, the row, the composer), and Esc on any home control returns to the
 * composer, where Esc hides the panel. A key a control already handled stays its own: an open
 * menu, popover or tooltip, the row's ←/→. So do keys from portaled content (menus, dialogs,
 * popovers, which take focus while open), which React bubbles here although they sit elsewhere in
 * the page. One exception: a stop's own tooltip, which shows on keyboard focus and leaves focus on
 * the stop, marks the Esc that closes it handled; that Esc still returns, so one press is enough.
 */
export function homeKeyDown(event: KeyboardEvent<HTMLElement>) {
  const root = event.currentTarget;
  const { target } = event;
  if (isComposingKey(event)) return;
  if (!(target instanceof HTMLElement) || !root.contains(target)) return;
  const stop = target.matches(`${CARD}, ${LAUNCH}`);
  if (event.key === 'Escape') {
    if (event.defaultPrevented && !stop) return;
    event.preventDefault();
    focusPanelInput();
    return;
  }
  if (event.defaultPrevented) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : null;
  if (direction === null || !stop) return;
  if (step(root, target, direction)) event.preventDefault();
}

/**
 * The ref for the home's root, and the route the composer's ↑/↓ take into it from an empty prompt
 * (`ComposerLeaveContext`) while the home is `active`: ↑ reaches the launch row, or the last card
 * without one.
 */
export function useHomeKeys(active: boolean) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const leave: ComposerLeave = (direction) => root !== null && step(root, null, direction);
  return { root: setRoot, leave: active ? leave : null };
}
