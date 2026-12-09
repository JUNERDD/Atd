import { useId, useState } from 'react';
import { ChevronDown, CircleAlert, KeyRound, PlugZap, ShieldOff, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginItem } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { cn } from '@atd/ui/lib/utils';
import { ItemContextMenu, ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import '../../components/open-row.css';
import { ExtensionRemoveDialog } from './extension-remove-dialog';
import { ExtensionMenu } from './extension-row';
import type { ExtensionMcpRow } from './extension-rows';
import { McpToolsPanelBody, PluginMcpAuthCodeRow } from './plugin-mcp-tools-panel';
import './plugin-page-flow.css';
import { TabRowSwitch } from './plugin-tab-lists';
import type { McpMatch } from './use-extension-matches';
import { resolveMcpServerTitle, useMcpServerTools } from './use-mcp-server-tools';
import {
  mcpCanConnect,
  mcpNeedsApproval,
  mcpNeedsAuth,
  useMcpApprovalLabel,
  useMcpStateLabel,
} from './use-mcp-state-label';
import { canConfirmMcpApproval } from './use-service-mcp';

interface McpRowHandlers {
  onOpen: (serverId: string) => void;
  onEnabled: (serverId: string, enabled: boolean) => void;
  onConnect: (serverId: string) => void;
  onAuthStart: (serverId: string) => void;
  onAuthComplete: (serverId: string, input: string) => void;
  onRequestApproval: (serverId: string) => void;
  onWithdrawApproval: (serverId: string) => void;
}

function PluginTabMcpRow({
  row,
  detailItem,
  pluginName,
  singleServer,
  pluginEnabled,
  connected,
  busy,
  issue,
  lockedReason,
  handlers,
  onRemove,
}: {
  row: ExtensionMcpRow;
  detailItem: PluginItem | null;
  pluginName: string;
  singleServer: boolean;
  pluginEnabled: boolean;
  connected: boolean;
  busy: boolean;
  issue: string | null;
  lockedReason: string | null;
  handlers: McpRowHandlers;
  onRemove: () => void;
}) {
  const { t } = useTranslation('settings');
  const mcpStateLabel = useMcpStateLabel();
  const approvalLabel = useMcpApprovalLabel();
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsPanelId = useId();
  const { serverId } = row;

  const pluginOff = !pluginEnabled;
  const serverOff = pluginEnabled && row.disabled;
  const needsApproval = mcpNeedsApproval(row.approval);
  const showConnect = mcpCanConnect(row.state) && !needsApproval;
  const showAuth = mcpNeedsAuth(row.state);
  const showWithdraw = row.approval === 'approved';
  const locked = !connected || busy;
  const canExpandTools = row.state === 'ready' && row.toolCount > 0 && !pluginOff && !serverOff;

  const fallbackBase = singleServer ? pluginName : detailItem?.localName || serverId;
  const serverTitle = resolveMcpServerTitle(detailItem?.title, fallbackBase, (base) =>
    t('extensions.plugins.page.singleMcp.serverTitle', { name: base }),
  );
  const endpoint = row.endpoint ?? detailItem?.mcp?.endpoint ?? null;
  const liveStatus =
    pluginOff || serverOff
      ? t('extensions.plugins.page.statusDisabled')
      : needsApproval
        ? approvalLabel(row.approval)
        : row.state === 'ready'
          ? t('extensions.plugins.page.singleMcp.toolsReady', { count: row.toolCount })
          : mcpStateLabel(row.state);
  const subtitle =
    pluginOff || serverOff ? liveStatus : [liveStatus, endpoint].filter(Boolean).join(' · ');
  const errorText = issue ?? (row.lastError || null);

  const prefetchedTools = useMcpServerTools(
    serverId,
    row.configRevision,
    row.toolCount,
    canExpandTools,
  );
  const showToolsPanel = canExpandTools && toolsOpen && prefetchedTools.status !== 'deferred';

  const setRunnable = (on: boolean) => {
    if (!on || row.disabled) handlers.onEnabled(serverId, on);
    if (on && needsApproval && canConfirmMcpApproval()) handlers.onRequestApproval(serverId);
  };

  const steps = showConnect || showAuth || showWithdraw;
  const menu =
    steps || !row.readOnly ? (
      <>
        {showConnect ? (
          <ItemMenuItem disabled={locked} onSelect={() => handlers.onConnect(serverId)}>
            <PlugZap />
            {t('extensions.connect')}
          </ItemMenuItem>
        ) : null}
        {showAuth ? (
          <ItemMenuItem disabled={locked} onSelect={() => handlers.onAuthStart(serverId)}>
            <KeyRound />
            {t('extensions.authenticate')}
          </ItemMenuItem>
        ) : null}
        {showWithdraw ? (
          <ItemMenuItem disabled={locked} onSelect={() => handlers.onWithdrawApproval(serverId)}>
            <ShieldOff />
            {t('extensions.mcpApproval.withdraw')}
          </ItemMenuItem>
        ) : null}
        {steps && !row.readOnly ? <ItemMenuSeparator /> : null}
        {row.readOnly ? null : (
          <ItemMenuItem variant="destructive" disabled={locked} onSelect={onRemove}>
            <Trash2 />
            {t('extensions.remove')}
          </ItemMenuItem>
        )}
      </>
    ) : null;

  const activeRow = !pluginOff && !serverOff;
  const action = !activeRow
    ? null
    : needsApproval && canConfirmMcpApproval()
      ? {
          label: t('extensions.plugins.attention.approvalAction'),
          disabled: locked,
          run: () => handlers.onRequestApproval(serverId),
        }
      : showAuth
        ? {
            label: t('extensions.authenticate'),
            disabled: locked,
            run: () => handlers.onAuthStart(serverId),
          }
        : showConnect
          ? {
              label: t('extensions.connect'),
              disabled: locked || row.state === 'connecting',
              run: () => handlers.onConnect(serverId),
            }
          : null;
  const rowToggleLabel = `${serverTitle}: ${t(
    showToolsPanel
      ? 'extensions.plugins.page.singleMcp.hideTools'
      : 'extensions.plugins.page.singleMcp.tools',
  )}`;

  return (
    <>
      <ItemContextMenu
        menu={
          menu ? <ExtensionMenu onDetails={() => handlers.onOpen(serverId)} menu={menu} /> : null
        }
      >
        <div
          className={
            canExpandTools
              ? 'plugin-flow-row plugin-flow-row-disclosure'
              : 'plugin-flow-row open-row'
          }
        >
          {canExpandTools ? (
            <button
              type="button"
              className="plugin-flow-row-toggle"
              aria-expanded={showToolsPanel}
              aria-controls={showToolsPanel ? toolsPanelId : undefined}
              aria-label={rowToggleLabel}
              onClick={() => setToolsOpen((open) => !open)}
            />
          ) : (
            <button
              type="button"
              className="open-row-button"
              aria-label={t('extensions.viewDetailsFor', { name: serverTitle })}
              onClick={() => handlers.onOpen(serverId)}
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-sm font-medium text-foreground">{serverTitle}</span>
              <span className="plugin-text-subtle font-mono text-xs">{serverId}</span>
            </div>
            {subtitle ? (
              <p
                className="mt-0.5 truncate text-xs text-muted-foreground"
                title={endpoint ?? subtitle}
              >
                {subtitle}
              </p>
            ) : null}
            {errorText ? (
              <p className="settings-inline-error mt-1" role="alert">
                <CircleAlert aria-hidden />
                <span>{errorText}</span>
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {canExpandTools ? (
              <>
                <div data-slot="item-actions" className="inline-flex items-center">
                  <button
                    type="button"
                    className="plugin-inline-link shrink-0 text-xs"
                    aria-label={t('extensions.viewDetailsFor', { name: serverTitle })}
                    onClick={() => handlers.onOpen(serverId)}
                  >
                    {t('extensions.plugins.page.singleMcp.serverDetails')}
                  </button>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <span>
                    {t(
                      showToolsPanel
                        ? 'extensions.plugins.page.singleMcp.hideTools'
                        : 'extensions.plugins.page.singleMcp.tools',
                    )}
                  </span>
                  <ChevronDown
                    className={cn('size-3.5 transition-transform', showToolsPanel && 'rotate-180')}
                    aria-hidden="true"
                  />
                </span>
              </>
            ) : action ? (
              <div data-slot="item-actions" className="inline-flex items-center">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={action.disabled}
                  onClick={action.run}
                >
                  {action.label}
                </Button>
              </div>
            ) : null}
            <div data-slot="item-actions" className="inline-flex items-center">
              <TabRowSwitch
                name={serverTitle}
                enabled={!row.disabled && !needsApproval}
                disabled={!connected}
                pending={busy}
                lockedReason={lockedReason}
                onEnabledChange={setRunnable}
              />
            </div>
          </div>
        </div>
      </ItemContextMenu>
      {activeRow && showAuth ? (
        <PluginMcpAuthCodeRow
          connected={connected}
          busy={busy}
          onSubmit={(code) => handlers.onAuthComplete(serverId, code)}
        />
      ) : null}
      {showToolsPanel ? (
        <McpToolsPanelBody id={toolsPanelId} state={prefetchedTools} toolCount={row.toolCount} />
      ) : null}
    </>
  );
}

/** Scheme A hairline `.plugin-flow-group` list for a multi-capability plugin's MCP tab. */
export function PluginTabMcpList({
  title,
  pluginName,
  pluginEnabled,
  items,
  detailItems,
  connected,
  busyId,
  busy,
  issues,
  lockedReason,
  onRemove,
  ...handlers
}: McpRowHandlers & {
  title: string;
  pluginName: string;
  pluginEnabled: boolean;
  items: readonly McpMatch[];
  detailItems?: readonly PluginItem[] | null | undefined;
  connected: boolean;
  busyId: string | null;
  busy: boolean;
  issues: Readonly<Record<string, string>>;
  lockedReason: string | null;
  onRemove: (serverId: string) => void;
}) {
  const { t } = useTranslation('settings');
  const [removing, setRemoving] = useState<string | null>(null);
  return (
    <section aria-label={title}>
      <div className="plugin-flow-group">
        {items.map(({ row }) => (
          <PluginTabMcpRow
            key={row.serverId}
            row={row}
            detailItem={
              detailItems?.find((item) => item.kind === 'mcp' && item.name === row.serverId) ?? null
            }
            pluginName={pluginName}
            singleServer={items.length === 1}
            pluginEnabled={pluginEnabled}
            connected={connected}
            busy={busy || busyId === row.serverId}
            issue={issues[row.serverId] ?? null}
            lockedReason={lockedReason}
            handlers={handlers}
            onRemove={() => setRemoving(row.serverId)}
          />
        ))}
      </div>
      <ExtensionRemoveDialog
        name={removing}
        title={t('extensions.removeTitle', { name: removing ?? '' })}
        description={t('extensions.removeDescription')}
        confirm={t('extensions.remove')}
        onCancel={() => setRemoving(null)}
        onConfirm={onRemove}
      />
    </section>
  );
}
