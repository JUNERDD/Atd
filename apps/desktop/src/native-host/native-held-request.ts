import type { EventPayload, NativeBridge, NativeEventName } from '../native-bridge/client';

/**
 * Subscribes to a native event before host hydration and holds the latest payload until the first
 * listener attaches. Pass `defer: true` when a cold-launch replay must wait a microtask for React
 * effects to commit (and survive StrictMode's immediate unmount-remount).
 */
export function nativeHeldEvent<E extends NativeEventName, T = EventPayload<E>>(
  native: NativeBridge,
  event: E,
  options?: { map?: (payload: EventPayload<E>) => T; defer?: boolean },
): (listener: (value: T) => void) => () => void {
  let hasWaiting = false;
  let waiting: T | undefined;
  const listeners = new Set<(value: T) => void>();
  native.on(event, (payload) => {
    const value = options?.map ? options.map(payload) : (payload as unknown as T);
    if (listeners.size === 0) {
      hasWaiting = true;
      waiting = value;
      return;
    }
    for (const listener of listeners) listener(value);
  });
  return (listener) => {
    listeners.add(listener);
    if (hasWaiting) {
      const deliver = () => {
        if (!hasWaiting || !listeners.has(listener)) return;
        hasWaiting = false;
        const value = waiting as T;
        waiting = undefined;
        listener(value);
      };
      if (options?.defer) queueMicrotask(deliver);
      else deliver();
    }
    return () => {
      listeners.delete(listener);
    };
  };
}

/**
 * A request the shell hands the panel page as soon as it is ready, without a payload: the selection
 * toolbar's Ask Atd (`selection.ask`) and the mini panel's New task (`task.new`). Subscribe before
 * the host's first await so no delivery is missed.
 */
export function nativeHeldRequest(
  native: NativeBridge,
  event: 'selection.ask' | 'task.new',
): (listener: () => void) => () => void {
  const subscribe = nativeHeldEvent(native, event, { map: () => undefined });
  return (listener) => subscribe(() => listener());
}
