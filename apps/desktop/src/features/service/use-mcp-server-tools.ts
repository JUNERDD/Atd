import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { McpToolSummary } from '@atd/agent-contracts';
import { queryClient } from '../../lib/query-client';
import { serviceApi } from './extension-writes';
import { serviceListKeys } from './use-service';

const TOOLS_LOADING_DELAY_MS = 150;

export type ToolsPanelState =
  | { status: 'ready'; tools: readonly McpToolSummary[] }
  | { status: 'error'; tools: readonly McpToolSummary[] }
  | { status: 'loading' | 'deferred'; tools: readonly McpToolSummary[] };

/** Resolves a friendly MCP server title, appending the localized MCP suffix unless already named. */
export function resolveMcpServerTitle(
  itemTitle: string | undefined,
  fallbackBase: string,
  format: (base: string) => string,
): string {
  const base = itemTitle?.trim() || fallbackBase;
  return /(?:^|[^a-z])mcp(?:$|[^a-z])/i.test(base) ? base : format(base);
}

/**
 * Reads one MCP server's tool list through the shared read-only `queryClient` cache
 * (`GET /v1/mcp/servers/:serverId/tools`) with deferred loading to avoid brief flashes on local
 * IPC reads.
 */
export function useMcpServerTools(
  serverId: string,
  revision: number | undefined,
  toolCount: number,
  enabled = true,
): ToolsPanelState {
  const query = useQuery(
    {
      queryKey: [...serviceListKeys.mcp, 'tools', serverId, revision ?? null, toolCount],
      queryFn: () => serviceApi().mcpServerTools(serverId),
      enabled: enabled && Boolean(window.desktop?.service),
      staleTime: Infinity,
      meta: { errorToast: false },
      placeholderData: (previous) => (previous?.serverId === serverId ? previous : undefined),
    },
    queryClient,
  );
  const pendingKey =
    enabled && query.isPending ? `${serverId}:${revision ?? ''}:${toolCount}` : null;
  const [delayedKey, setDelayedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!pendingKey) return;
    const timer = window.setTimeout(() => setDelayedKey(pendingKey), TOOLS_LOADING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [pendingKey]);

  if (query.data) return { status: 'ready', tools: query.data.tools };
  if (query.isError) return { status: 'error', tools: [] };
  return {
    status: pendingKey !== null && delayedKey === pendingKey ? 'loading' : 'deferred',
    tools: [],
  };
}
