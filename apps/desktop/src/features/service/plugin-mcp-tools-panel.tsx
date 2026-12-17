import { useId, useState } from 'react';
import { ChevronDown, ChevronRight, CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Input } from '@atd/ui/components/input';
import { Skeleton } from '@atd/ui/components/skeleton';
import { isComposingKey } from '@atd/ui/lib/ime';
import { cn } from '@atd/ui/lib/utils';
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import '../../components/open-row.css';
import type { ExtensionMcpRow } from './extension-rows';
import './plugin-page-flow.css';
import { useMcpServerTools, type ToolsPanelState } from './use-mcp-server-tools';
import { mcpNeedsApproval, useMcpStateLabel } from './use-mcp-state-label';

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

/** Passive read-only body for an expanded inline MCP tools disclosure inside `.plugin-flow-group`. */
export function McpToolsPanelBody({
  id,
  state,
  toolCount,
}: {
  id?: string | undefined;
  state: ToolsPanelState;
  toolCount: number;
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
}: {
  id?: string | undefined;
  serverId: string;
  revision?: number | undefined;
  toolCount: number;
}) {
  const state = useMcpServerTools(serverId, revision, toolCount);
  return <McpToolsPanelBody id={id} state={state} toolCount={toolCount} />;
}

/**
 * Compact Scheme A hairline row inside `.plugin-flow-group` for pasting a manual OAuth
 * authorization code when an MCP server is in `auth_required` state.
 */
export function PluginMcpAuthCodeRow({
  connected,
  busy,
  onSubmit,
}: {
  connected: boolean;
  busy: boolean;
  onSubmit: (code: string) => void;
}) {
  const { t } = useTranslation('settings');
  const [authCode, setAuthCode] = useState('');
  const trimmed = authCode.trim();
  const locked = !connected || busy;

  const submit = () => {
    if (locked || !trimmed) return;
    onSubmit(trimmed);
    setAuthCode('');
  };

  return (
    <div className="plugin-flow-row plugin-flow-row-compact plugin-tools-panel">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Input
          aria-label={t('extensions.authCodeLabel')}
          placeholder={t('extensions.authCodePlaceholder')}
          className="h-7 min-w-0 flex-1 font-mono text-xs"
          value={authCode}
          disabled={!connected}
          readOnly={busy}
          onChange={(event) => setAuthCode(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || isComposingKey(event)) return;
            event.preventDefault();
            submit();
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!connected || !trimmed}
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          className="shrink-0 aria-disabled:opacity-50"
          onClick={submit}
        >
          {t('extensions.authSubmit')}
        </Button>
      </div>
    </div>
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
            <span className="plugin-text-subtle font-mono text-xs wrap-anywhere">
              {mcpRow.serverId}
            </span>
            {canExpandTools && <McpToolsLabel open={showToolsPanel} />}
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
        <div className="flex shrink-0 items-center gap-2 empty:hidden">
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
          {!canExpandTools && (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              <span>{t('extensions.plugins.page.singleMcp.serverDetails')}</span>
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </span>
          )}
        </div>
      </div>

      {showToolsPanel ? (
        <McpToolsPanelBody id={toolsPanelId} state={prefetchedTools} toolCount={mcpRow.toolCount} />
      ) : null}
    </>
  );
}

/** The row's overlay button handles input, leaving the server actions independent. */
export function McpToolsLabel({ open }: { open: boolean }) {
  const { t } = useTranslation('settings');
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
      aria-hidden
    >
      {open
        ? t('extensions.plugins.page.singleMcp.hideTools')
        : t('extensions.plugins.page.singleMcp.tools')}
      <ChevronDown
        className={cn('size-3.5 motion-safe:transition-transform', open && 'rotate-180')}
      />
    </span>
  );
}
