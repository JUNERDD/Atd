import type { InvalidateFrame, McpApprovalRequestResult } from '@atd/agent-contracts';
import { createServiceBridge } from '../client/service/bridge-client';
import { handleExtensionRequest } from '../client/service/extension-requests';
import type { ServiceBridge, ServiceEvent } from '../client/service/ipc';
import type { NativeBridge } from '../native-bridge/client';
import type { NativeConnection } from './native-connection';

export type HostSurface = 'panel' | 'settings' | 'onboarding' | 'view' | 'clipboard';

/**
 * The service event an invalidation frame raises in a window, or null when it raises none. A
 * runtime's `pluginOpen` reaches only the panel, the one window that opens what a plugin's command
 * asks for (its overlay layer, or `pluginSurface.open` for a standalone surface).
 */
function serviceEventOf(frame: InvalidateFrame, surface: HostSurface): ServiceEvent | null {
  const { pluginId } = frame;
  switch (frame.scope) {
    case 'extensions':
    case 'pluginConsents':
    case 'contributions':
      return { type: frame.scope };
    case 'pluginViews':
      return pluginId === undefined ? null : { type: 'pluginViews', pluginId };
    case 'pluginSurfaces':
      return pluginId === undefined || frame.channel === undefined
        ? null
        : { type: 'pluginSurfaces', pluginId, channel: frame.channel };
    case 'pluginOpen':
      return surface !== 'panel' || pluginId === undefined || frame.target === undefined
        ? null
        : {
            type: 'pluginOpen',
            pluginId,
            target: frame.target,
            ...(frame.context === undefined ? {} : { context: frame.context }),
          };
    // Other owners follow these scopes themselves (settings, apps, automations, status items…).
    case 'settings':
    case 'commands':
    case 'providers':
    case 'memory':
    case 'task':
    case 'task.deleted':
    case 'apps':
    case 'chromeSites':
    case 'widgets':
    case 'automations':
    case 'taskNotices':
    case 'pluginNotices':
    case 'statusItems':
    case 'addons':
      return null;
  }
}

/**
 * A window's service bridge (`window.desktop.service`): its extension requests run over the
 * relay, and its service events follow the connection's status and invalidation frames. Install
 * it where the window's other invalidation listeners are, so their order stays as it was.
 */
export function nativeService(
  connection: NativeConnection,
  native: NativeBridge,
  surface: HostSurface,
): ServiceBridge {
  const listeners = new Set<(event: ServiceEvent) => void>();
  const emit = (event: ServiceEvent) => {
    for (const listener of listeners) listener(event);
  };
  connection.onStatus((status) => emit({ type: 'status', status }));
  connection.onInvalidate((frame) => {
    const event = serviceEventOf(frame, surface);
    if (event) emit(event);
  });
  const openLink = async (url: string) => void (await native.call('link.open', { url }));
  return createServiceBridge(
    async (request) => {
      if (request.action === 'status') return connection.status();
      if (
        request.action === 'connect' ||
        request.action === 'disconnect' ||
        request.action === 'startLocal'
      )
        throw new Error('The app starts and connects the service on its own.');
      // Every other action is an extension request.
      return handleExtensionRequest(connection.options(), request, {
        openExternal: openLink,
        // Swift shows what would run and approves it itself; the page names the server only.
        requestMcpApproval: (serverId): Promise<McpApprovalRequestResult> =>
          native.call('approval.request', { kind: 'mcpServer', serverId }),
        // Swift reads what it trusts from the service and records the trust itself (C22).
        requestPluginTrust: (pluginId): Promise<McpApprovalRequestResult> =>
          native.call('approval.request', { kind: 'pluginTrust', pluginId }),
      });
    },
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  );
}
