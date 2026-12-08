/**
 * Typed event bus bridging transcript connect cards (`McpAuthBanner`, `PluginCardInline`) and the
 * mounted `PluginConnectDialog` without cross-feature imports.
 */
export interface PluginConnectRequest {
  pluginId: string;
  mode?: 'add' | 'auth' | 'config';
  serverId?: string;
  onConnected?: () => void;
}

type PluginConnectListener = (request: PluginConnectRequest) => void;

const listeners = new Set<PluginConnectListener>();

export function requestPluginConnect(request: PluginConnectRequest): void {
  for (const listener of Array.from(listeners)) {
    listener(request);
  }
}

export function subscribePluginConnect(listener: PluginConnectListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
