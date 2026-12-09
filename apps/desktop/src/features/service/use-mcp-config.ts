import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { wireServiceBridge } from '../../lib/bridge-cache';
import { messageOf } from '../../lib/errors';
import { queryClient } from '../../lib/query-client';
import { asMcpConfig, type ExtensionMcpConfig } from './extension-detail-rows';
import { serviceListKeys } from './use-service';

export type McpConfigLoad =
  | { serverId: string; config: ExtensionMcpConfig | null }
  | { serverId: string; error: string };

/**
 * Reads the configured record behind one server through the shared renderer query cache so
 * revisiting an MCP page renders immediately without a placeholder flash. Refetches when the
 * server enters or leaves the status list (`listed`), and waits for an in-flight refresh before
 * reporting a missing server in case a newly created server has not landed in cache yet.
 */
export function useMcpConfig(serverId: string | null, listed: boolean) {
  const bridge = window.desktop?.service;
  const { data, error, isFetching, refetch } = useQuery(
    {
      queryKey: serviceListKeys.mcpServers,
      queryFn: async () => {
        if (!bridge) throw new Error('Open the desktop app to manage the service.');
        wireServiceBridge(bridge);
        const result = await bridge.mcpServers();
        return result.servers.flatMap((record) => asMcpConfig(record) ?? []);
      },
      enabled: Boolean(serverId && bridge),
      gcTime: Infinity,
      meta: { errorToast: false },
    },
    queryClient,
  );

  const prevListedRef = useRef(listed);
  useEffect(() => {
    if (prevListedRef.current !== listed) {
      prevListedRef.current = listed;
      if (serverId && bridge) void refetch();
    }
  }, [bridge, listed, refetch, serverId]);

  let loaded: McpConfigLoad | null = null;
  if (serverId) {
    if (data !== undefined) {
      const config = data.find((item) => item.serverId === serverId) ?? null;
      if (config !== null) loaded = { serverId, config };
      else if (!isFetching) {
        loaded = error ? { serverId, error: messageOf(error) } : { serverId, config: null };
      }
    } else if (error) {
      loaded = { serverId, error: messageOf(error) };
    }
  }
  return { loaded, retry: () => void refetch() };
}
