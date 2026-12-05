import { useSyncExternalStore } from 'react';
import type { PluginOpenContext } from '@atd/agent-contracts';
import type { PluginViewTarget } from './view-session';

/** A plugin's `overlay` surface to show in the panel overlay, with what it was opened on. */
export interface OverlaySurfaceTarget {
  pluginId: string;
  surface: string;
  context: PluginOpenContext;
}

/**
 * What is open in the panel overlay: one of a plugin's host views or its `overlay` surface, and
 * the title it has until the view's tree or the surface's description names one.
 */
export type OpenPluginView = {
  /** Unique per opening; the overlay's React key. */
  key: string;
  /** The command's title (or the action's, for a pushed view). */
  title: string;
} & (
  | { kind: 'view'; target: PluginViewTarget }
  | { kind: 'surface'; target: OverlaySurfaceTarget }
);

type Listener = () => void;

let stack: readonly OpenPluginView[] = [];
const listeners = new Set<Listener>();

function set(next: readonly OpenPluginView[]) {
  stack = next;
  for (const listener of listeners) listener();
}

const entry = (target: PluginViewTarget, title: string): OpenPluginView => ({
  key: crypto.randomUUID(),
  kind: 'view',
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

/** Opens an `overlay` surface in the panel overlay, in place of any open there. */
export function openOverlaySurface(target: OverlaySurfaceTarget, title: string): void {
  set([{ key: crypto.randomUUID(), kind: 'surface', target, title }]);
}

/** Opens a view over the top one (a `push` action); the way back returns to it as it was. */
export function pushPluginView(target: PluginViewTarget, title: string): void {
  set([...stack, entry(target, title)]);
}

/**
 * Closes a view or surface: its back action, `close` in a view's answer, or a surface's own
 * `close`.
 */
export function closePluginView(key: string): void {
  set(stack.filter((open) => open.key !== key));
}

const subscribe = (listener: Listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What is open in the panel overlay, bottom first; only the last one is interactive. */
export function usePluginViewStack(): readonly OpenPluginView[] {
  return useSyncExternalStore(subscribe, () => stack);
}
