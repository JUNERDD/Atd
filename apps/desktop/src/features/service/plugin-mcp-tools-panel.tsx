import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { McpToolSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Skeleton } from '@atd/ui/components/skeleton';
import { cn } from '@atd/ui/lib/utils';
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import '../../components/open-row.css';
import { queryClient } from '../../lib/query-client';
import type { ExtensionMcpRow } from './extension-rows';
import { serviceApi } from './extension-writes';
import './plugin-page-flow.css';
import { mcpNeedsApproval, useMcpStateLabel } from './use-mcp-state-label';
import { serviceListKeys } from './use-service';

const TOOLS_LOADING_DELAY_MS = 150;

type ToolsPanelState =
  | { status: 'ready'; tools: readonly McpToolSummary[] }
  | { status: 'error'; tools: readonly McpToolSummary[] }
  | { status: 'loading' | 'deferred'; tools: readonly McpToolSummary[] };

function useMcpServerTools(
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

function ToolChipPlaceholder({ slot }: { slot: number }) {
  const variant = slot % 4;
  return (
    <span className="inline-flex h-5 items-center">
      <Skeleton
        className={cn(
          'h-3 rounded-full',
          variant === 0 && 'w-24',
          variant === 1 && 'w-32',
          variant === 2 && 'w-20',
          variant === 3 && 'w-28',
        )}
      />
    </span>
  );
}

function ToolsPanelBody({
  id,
  state,
  toolCount,
  onOpenDetails,
}: {
  id?: string | undefined;
  state: ToolsPanelState;
  toolCount: number;
  onOpenDetails?: (() => void) | undefined;
}) {
  const { t } = useTranslation('settings');
  const { status, tools } = state;
  if (status === 'deferred') return null;

  const placeholderCount = Math.min(Math.max(toolCount, 3), 8);

  return (
    <div id={id} className="plugin-flow-row-stack plugin-tools-panel">
      {status === 'loading' ? (
        <LoadingPlaceholder label={t('extensions.plugins.page.singleMcp.toolsLoading')}>
          <div className="plugin-tools-list">
            {Array.from({ length: placeholderCount }, (_, index) => (
              <ToolChipPlaceholder key={index} slot={index} />
            ))}
          </div>
        </LoadingPlaceholder>
      ) : status === 'error' ? (
        <p className="settings-inline-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{t('extensions.plugins.page.singleMcp.toolsError')}</span>
        </p>
      ) : tools.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('extensions.plugins.page.singleMcp.toolsEmpty')}
        </p>
      ) : (
        <div className="plugin-tools-list">
          {tools.map((tool) => {
            const hint = tool.description || tool.title;
            return (
              <span key={tool.name} className="plugin-tools-item" title={hint || undefined}>
                {tool.name}
              </span>
            );
          })}
        </div>
      )}
      {onOpenDetails ? (
        <div className="plugin-tools-footer">
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto px-0 text-muted-foreground hover:text-foreground"
            onClick={onOpenDetails}
          >
            {t('extensions.plugins.page.singleMcp.openServerDetails')}
            <ChevronRight data-icon="inline-end" aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Shared passive read-only MCP tools list rendered inline inside `.plugin-flow-group` (for Scheme A
 * single-MCP plugins) and on `McpDetailsPage` (for read-only plugin servers). Reads through the
 * shared `queryClient` cache (`GET /v1/mcp/servers/:serverId/tools`) with deferred loading to avoid
 * brief flashes on local IPC reads.
 */
export function PluginMcpToolsPanel({
  id,
  serverId,
  revision,
  toolCount,
  onOpenDetails,
}: {
  id?: string | undefined;
  serverId: string;
  revision?: number | undefined;
  toolCount: number;
  onOpenDetails?: (() => void) | undefined;
}) {
  const state = useMcpServerTools(serverId, revision, toolCount);
  return (
    <ToolsPanelBody id={id} state={state} toolCount={toolCount} onOpenDetails={onOpenDetails} />
  );
}

/**
 * Row 2 of `ConnectedSingleMcpGroup`: shows the underlying MCP server's title, id, tool count, and
 * redacted endpoint. When the server is ready with tools, toggles an inline `PluginMcpToolsPanel`
 * directly inside `.plugin-flow-group`; otherwise navigates to the MCP server details page.
 */
export function PluginMcpServerRow({
  serverTitle,
  endpoint,
  mcpRow,
  mcpIssue,
  mcpBusy,
  locked,
  pluginOff,
  serverOff,
  showRow1Connect,
  onConnect,
  onOpenMcp,
}: {
  serverTitle: string;
  endpoint: string | null;
  mcpRow: ExtensionMcpRow;
  mcpIssue: string | null;
  mcpBusy: boolean;
  locked: boolean;
  pluginOff: boolean;
  serverOff: boolean;
  showRow1Connect: boolean;
  onConnect: () => void;
  onOpenMcp: (serverId: string) => void;
}) {
  const { t } = useTranslation('settings');
  const mcpStateLabel = useMcpStateLabel();
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsPanelId = useId();

  const liveStatus =
    mcpRow.state === 'ready'
      ? t('extensions.plugins.page.singleMcp.toolsReady', { count: mcpRow.toolCount })
      : mcpStateLabel(mcpRow.state);
  const serverSubtitle = [liveStatus, endpoint].filter(Boolean).join(' · ');
  const errorText = mcpIssue ?? (mcpRow.lastError || null);
  const showRow2Connect =
    Boolean(errorText) &&
    !showRow1Connect &&
    !pluginOff &&
    !serverOff &&
    !mcpNeedsApproval(mcpRow.approval);
  const canExpandTools =
    mcpRow.state === 'ready' && mcpRow.toolCount > 0 && !pluginOff && !serverOff;
  // Warm the shared read-only tool cache passively while Row 2 is visible so expanding renders on frame 0.
  const prefetchedTools = useMcpServerTools(
    mcpRow.serverId,
    mcpRow.configRevision,
    mcpRow.toolCount,
    canExpandTools,
  );
  const showToolsPanel = canExpandTools && toolsOpen && prefetchedTools.status !== 'deferred';

  return (
    <>
      <div
        className={
          canExpandTools ? 'plugin-flow-row plugin-flow-row-disclosure' : 'plugin-flow-row open-row'
        }
      >
        {canExpandTools ? (
          <button
            type="button"
            className="plugin-flow-row-toggle"
            aria-expanded={showToolsPanel}
            aria-controls={showToolsPanel ? toolsPanelId : undefined}
            aria-label={`${serverTitle}: ${
              showToolsPanel
                ? t('extensions.plugins.page.singleMcp.hideTools')
                : t('extensions.plugins.page.singleMcp.tools')
            }`}
            onClick={() => setToolsOpen((open) => !open)}
          />
        ) : (
          <button
            type="button"
            className="open-row-button"
            aria-label={t('extensions.viewDetailsFor', { name: serverTitle })}
            onClick={() => onOpenMcp(mcpRow.serverId)}
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-sm font-medium text-foreground">{serverTitle}</span>
            <span className="font-mono text-xs text-muted-foreground">{mcpRow.serverId}</span>
          </div>
          {serverSubtitle ? (
            <p
              className="mt-0.5 truncate text-xs text-muted-foreground"
              title={endpoint ?? serverSubtitle}
            >
              {serverSubtitle}
            </p>
          ) : null}
          {errorText ? (
            <p className="settings-inline-error mt-1" role="alert">
              <CircleAlert aria-hidden />
              <span>{errorText}</span>
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {showRow2Connect ? (
            <div data-slot="item-actions" className="inline-flex items-center">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={locked || mcpBusy || mcpRow.state === 'connecting'}
                aria-busy={mcpBusy || undefined}
                onClick={onConnect}
              >
                {t('extensions.connect')}
              </Button>
            </div>
          ) : null}
          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
            {canExpandTools ? (
              <>
                <span>
                  {showToolsPanel
                    ? t('extensions.plugins.page.singleMcp.hideTools')
                    : t('extensions.plugins.page.singleMcp.tools')}
                </span>
                <ChevronDown
                  className={cn('size-3.5 transition-transform', showToolsPanel && 'rotate-180')}
                  aria-hidden="true"
                />
              </>
            ) : (
              <>
                <span>{t('extensions.plugins.page.singleMcp.serverDetails')}</span>
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </>
            )}
          </span>
        </div>
      </div>

      {showToolsPanel ? (
        <ToolsPanelBody
          id={toolsPanelId}
          state={prefetchedTools}
          toolCount={mcpRow.toolCount}
          onOpenDetails={() => onOpenMcp(mcpRow.serverId)}
        />
      ) : null}
    </>
  );
}
