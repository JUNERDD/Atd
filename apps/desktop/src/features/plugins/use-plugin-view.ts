import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { HostViewEvent } from '@atd/agent-contracts';
import {
  PluginViewSession,
  type PluginViewSnapshot,
  type PluginViewState,
  type PluginViewTarget,
} from './host-view/view-session';

export interface PluginView {
  /** The host's id for this open view, the same for every event while it stays open. */
  instance: string;
  state: PluginViewState;
  /** An event other than `search` waits for the plugin's answer. */
  busy: boolean;
  send: (event: HostViewEvent) => void;
  /** The search text changed under plugin filtering; sent once typing pauses. */
  search: (query: string) => void;
  /** Asks again after an error: `refresh` once the view had a tree, else `load`. */
  retry: () => void;
}

const CLOSED: PluginViewSnapshot = { state: { status: 'loading' }, busy: false };
const noSubscription = () => () => {};
const closed = () => CLOSED;
const ignore = () => {};

/**
 * One open host view in a component (`PluginViewSession`): it opens while `target` names it, the
 * same object for as long as the view stays, and stops when the target changes or the component
 * unmounts. `onClose` runs when the plugin closes it.
 */
export function usePluginView(target: PluginViewTarget | null, onClose: () => void): PluginView {
  const session = useMemo(() => (target ? new PluginViewSession(target) : null), [target]);
  useEffect(() => session?.start(), [session]);
  useEffect(() => session?.whenClosed(onClose), [session, onClose]);
  const { state, busy } = useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    session?.getSnapshot ?? closed,
  );
  return {
    instance: session?.instance ?? '',
    state,
    busy,
    send: session?.send ?? ignore,
    search: session?.search ?? ignore,
    retry: session?.retry ?? ignore,
  };
}
