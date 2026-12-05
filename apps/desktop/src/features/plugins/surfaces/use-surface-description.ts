import { useQuery } from '@tanstack/react-query';
import type { PluginSurfaceDescription } from '@atd/agent-contracts';
import i18n from '../../../i18n';
import { pluginSurfaceKey } from '../../../lib/bridge-cache';
import { queryClient } from '../../../lib/query-client';
import { serviceListQuery, useServiceStatus } from '../../service/use-service';

/**
 * Whether a plugin surface can be shown (R2, `PluginSurfaceDescription`): its type, title,
 * plugin name and revision, and the state of its document. `revision` asks about that revision
 * (a tool call's), else the plugin's active one. Read while the service is connected and shared by
 * every host of the surface; the service lists' refresh (a plugin switched on or off, updated or
 * removed, and a reconnect) reads it again. A failed read is shown by the host, never as a toast.
 */
export function useSurfaceDescription(pluginId: string, surface: string, revision?: string) {
  const connected = useServiceStatus().status?.state === 'connected';
  return useQuery(
    {
      ...serviceListQuery<PluginSurfaceDescription>(
        pluginSurfaceKey(pluginId, surface, revision),
        (bridge) => bridge.describePluginSurface(pluginId, surface, revision),
        connected,
      ),
      retry: false,
      meta: { errorToast: false },
    },
    queryClient,
  );
}

/** The same answer outside React, read again unless one arrived within the last second. */
export function fetchSurfaceDescription(
  pluginId: string,
  surface: string,
): Promise<PluginSurfaceDescription> {
  const bridge = window.desktop?.service;
  return queryClient.fetchQuery({
    queryKey: pluginSurfaceKey(pluginId, surface),
    queryFn: () => {
      if (!bridge) throw new Error(i18n.t('panel:errors.openDesktopApp'));
      return bridge.describePluginSurface(pluginId, surface);
    },
    staleTime: 1_000,
  });
}
