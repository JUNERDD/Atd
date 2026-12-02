import { useSyncExternalStore } from 'react';
import type { PluginViewTarget } from './view-session';

/** A view open in the panel overlay: what to show, and the title it has until its tree names one. */
export interface OpenPluginView {
  /** Unique per opening; the overlay's React key. */
  key: string;
  target: PluginViewTarget;
  /** The command's title (or the action's, for a pushed view). */
  title: string;
}

type Listener = () => void;

let stack: readonly OpenPluginView[] = [];
const listeners = new Set<Listener>();

function set(next: readonly OpenPluginView[]) {
  stack = next;
  for (const listener of listeners) listener();
}

const entry = (target: PluginViewTarget, title: string): OpenPluginView => ({
  key: crypto.randomUUID(),
  target,
  title,
});

/**
 * Opens a view in the panel overlay, in place of any open there: a view command, or a view the
 * `/` list hands over. The panel is shown by the caller.
 */
export function openPluginView(target: PluginViewTarget, title: string): void {
  set([entry(target, title)]);
}

/** Opens a view over the top one (a `push` action); the way back returns to it as it was. */
export function pushPluginView(target: PluginViewTarget, title: string): void {
  set([...stack, entry(target, title)]);
}

/** Closes the top view: its back action, or `close` in the plugin's answer. */
export function closePluginView(key: string): void {
  set(stack.filter((open) => open.key !== key));
}

const subscribe = (listener: Listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The views open in the panel overlay, bottom first; only the last one is interactive. */
export function usePluginViewStack(): readonly OpenPluginView[] {
  return useSyncExternalStore(subscribe, () => stack);
}
