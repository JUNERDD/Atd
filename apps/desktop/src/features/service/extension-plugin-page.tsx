import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { showToast } from '../../components/toast-store';
import { useAppDelete } from '../apps/use-app-delete';
import { hasPluginSettings } from '../plugins/surfaces/settings-surface';
import { useSettingsSubpage } from '../settings/settings-navigation';
import { resolvePluginUpdateVersion } from './extension-filter-model';
import { PluginUninstallDialog } from './plugin-card';
import { PluginConnectSession, type PluginConnectRenderSlot } from './plugin-connect-card';
import { PluginPreinstallSummary, QuietSecurityNote } from './plugin-preinstall-summary';
import { PluginConsentAlerts } from './plugin-consent-alerts';
import { PluginReinstallAlert } from './plugin-development-card';
import { PluginDiagnostics } from './plugin-diagnostics';
import { PluginIdentityHeader } from './plugin-identity-header';
import { PluginCapabilitiesTabs } from './plugin-item-tabs';
import {
  PluginDisabledNotice,
  PluginMetadataFooter,
  PluginSubpageShell,
  PluginUpdateNotice,
} from './plugin-metadata-disclosure';
import { PluginPageLoadingView } from './plugin-page-loading';
import './plugin-page-flow.css';
import { USER_PLUGIN_ID } from './plugin-rows';
import { ConnectedSingleMcpGroup } from './plugin-single-mcp-group';
import { PluginStatusAlerts } from './plugin-status';
import type { ExtensionItemKind, PluginPageFocus } from './use-extension-route';
import type { Extensions } from './use-extensions';
import { useMcpStateLabel } from './use-mcp-state-label';
import { usePluginPageConnect, type PluginItemActions } from './use-plugin-item-actions';
import {
  resolvePluginInlineStatus,
  resolveSafeHomepageUrl,
  usePluginPageState,
} from './use-plugin-page-state';

/**
 * Unified plugin secondary page (`扩展 › <Plugin>` / `Extensions › <Plugin>`): serves both
 * uninstalled official catalog plugins (pre-connect) and installed/host plugins under Scheme A's
 * calm native settings flow — borderless identity header, optional inline setup card, uniform
 * underline capability tabs (including single-kind / single-MCP plugins), and borderless metadata
 * footer.
 */
export function ExtensionPluginPage({
  pluginId,
  focus,
  extensions,
  actions,
  onBack,
  onOpenItem,
  onUpdate,
  onOpenApp,
}: {
  pluginId: string;
  focus?: PluginPageFocus | undefined;
  extensions: Extensions;
  actions: PluginItemActions;
  onBack: () => void;
  onOpenItem: (kind: ExtensionItemKind, name: string) => void;
  onUpdate: () => void;
  onOpenApp: () => void;
}) {
  const { t } = useTranslation('settings');
  const mcpStateLabel = useMcpStateLabel();
  const { connected, busy, pluginMutations } = extensions;
  const appDelete = useAppDelete(onBack);
  const [addedInVisit, setAddedInVisit] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [loggedOutIds, setLoggedOutIds] = useState<ReadonlySet<string>>(() => new Set());

  const page = usePluginPageState(pluginId, extensions, addedInVisit, loggedOutIds);
  const flow = usePluginPageConnect({
    pluginId,
    focus,
    page,
    extensions,
    actions,
    loggedOutIds,
    onAddedInVisit: () => setAddedInVisit(true),
    onSetLoggedOut: (serverId, loggedOut) =>
      setLoggedOutIds((current) => {
        const next = new Set(current);
        if (loggedOut) next.add(serverId);
        else next.delete(serverId);
        return next;
      }),
    onClearLoggedOut: () => setLoggedOutIds(new Set()),
    onOpenItem,
    onUpdateFallback: onUpdate,
  });

  const { plugin, detail, catalogEntry, singleMcp, name } = page;
  const pluginBusy = busy?.kind === 'plugin' && busy.id === pluginId;
  const locked = !connected || pluginBusy;
  useSettingsSubpage({ title: name, backLabel: t('extensions.plugins.page.back') });

  if (!page.knownUninstalled && (!plugin || !detail)) {
    const error = page.loaded && 'error' in page.loaded ? page.loaded.error : null;
    return (
      <PluginPageLoadingView
        plugin={plugin}
        catalogEntry={catalogEntry}
        name={name}
        version={plugin?.version ?? catalogEntry?.version}
        description={page.description}
        error={error}
        onRetry={page.retry}
      />
    );
  }

  const version = plugin?.version ?? catalogEntry?.version;
  const availableUpdateVersion = plugin
    ? resolvePluginUpdateVersion(plugin, catalogEntry ?? undefined)
    : null;

  const renderFlow = (slot: PluginConnectRenderSlot | null) => {
    const headerLocked = locked || flow.updating || Boolean(slot?.busy);
    const homepageUrl = resolveSafeHomepageUrl(
      detail?.manifest?.homepage,
      slot?.preview?.plugin.manifest.homepage,
    );
    const showingConfigForm =
      slot?.step === 'form' || (slot?.step === 'loading' && flow.connectTarget?.mode === 'config');
    const suppressSettingsTab = detail
      ? showingConfigForm && detail.userConfig.length === 0 && !page.hasSettingsSurface
      : false;
    const hasSettings = detail ? !suppressSettingsTab && hasPluginSettings(detail) : false;
    const status =
      flow.recoveringReauthId !== null
        ? { tone: 'blue' as const, label: t('extensions.plugins.page.statusConnecting') }
        : resolvePluginInlineStatus({
            plugin,
            detail,
            catalogEntry,
            mcpRows: page.mcpServers,
            connectStep: slot?.step ?? null,
            loggedOutIds,
            disconnectedLabel: mcpStateLabel('disconnected'),
            t,
          });
    const oauthTargetId = flow.canManageOAuth(slot !== null) ? flow.primaryMcp?.row.serverId : null;
    const signInTargetId = flow.canOptionalSignIn(slot !== null)
      ? flow.primaryMcp?.row.serverId
      : null;
    return (
      <PluginSubpageShell label={t('extensions.plugins.page.label')}>
        <PluginIdentityHeader
          plugin={plugin}
          catalogEntry={catalogEntry}
          name={name}
          version={version}
          description={page.description}
          status={status}
          connectSlot={slot}
          connected={connected}
          pluginBusy={pluginBusy || flow.updating}
          appDeleteBusy={plugin ? appDelete.busy(plugin.id) : false}
          availableUpdateVersion={availableUpdateVersion}
          homepageUrl={homepageUrl}
          onEnabledChange={flow.setEnabled}
          onReauthenticate={
            oauthTargetId ? () => flow.openReauthenticate(oauthTargetId) : undefined
          }
          onSignIn={signInTargetId ? () => flow.openReauthenticate(signInTargetId) : undefined}
          onDisconnect={oauthTargetId ? () => flow.handleDisconnect(oauthTargetId) : undefined}
          onEditCredentials={
            singleMcp !== null && Boolean(detail?.settings) && !showingConfigForm
              ? flow.openEditCredentials
              : undefined
          }
          onWithdrawApproval={
            singleMcp !== null && singleMcp.row.approval === 'approved'
              ? () => actions.mcpWithdrawApproval(singleMcp.row.serverId)
              : undefined
          }
          onOpenServerDetails={
            singleMcp ? () => onOpenItem('mcp', singleMcp.row.serverId) : undefined
          }
          onOpenApp={plugin?.app ? onOpenApp : undefined}
          onUpdate={plugin?.updatable ? flow.handleUpdate : undefined}
          onDeleteOrUninstall={
            plugin && (plugin.removable || plugin.app)
              ? () =>
                  plugin.app ? appDelete.confirm({ id: plugin.id, name }) : setUninstalling(true)
              : undefined
          }
        />
        <PluginUpdateNotice
          version={availableUpdateVersion}
          busy={flow.updating}
          disabled={headerLocked}
          onUpdate={flow.handleUpdate}
        />
        {plugin &&
        flow.installed &&
        !plugin.enabled &&
        plugin.enableable &&
        flow.pinnedTarget === null ? (
          <PluginDisabledNotice
            name={name}
            disabled={headerLocked}
            onEnable={() => flow.setEnabled(true)}
          />
        ) : null}
        {plugin ? <PluginStatusAlerts name={name} engine={plugin.engine} /> : null}
        {plugin && flow.installed ? (
          <PluginConsentAlerts plugin={plugin} name={name} connected={connected} focus={focus} />
        ) : null}
        {detail?.development ? (
          <PluginReinstallAlert name={name} development={detail.development} />
        ) : null}
        {slot?.body}
        {plugin && detail ? (
          <>
            {singleMcp ? (
              <ConnectedSingleMcpGroup
                name={name}
                plugin={plugin}
                detail={detail}
                catalogEntry={catalogEntry}
                mcpRow={singleMcp.row}
                mcpConfig={singleMcp.config}
                mcpItem={singleMcp.item}
                mcpIssue={extensions.mcp.issues[singleMcp.row.serverId] ?? null}
                mcpBusy={
                  extensions.mcp.busyId === singleMcp.row.serverId ||
                  flow.recoveringReauthId === singleMcp.row.serverId ||
                  (busy?.kind === 'mcp' && busy.name === singleMcp.row.serverId)
                }
                locked={locked}
                showConnectionRow={!slot}
                onReauthenticate={() => flow.openReauthenticate(singleMcp.row.serverId)}
                onDisconnect={() => flow.handleDisconnect(singleMcp.row.serverId)}
                onEditCredentials={flow.openEditCredentials}
                onEnableMcpServer={() =>
                  actions.setItemEnabled(
                    {
                      pluginId: plugin.id,
                      origin: plugin.origin,
                      kind: 'mcp',
                      name: singleMcp.row.serverId,
                      localName: singleMcp.item?.localName ?? null,
                    },
                    true,
                    (enabled) => page.setItemEnabled('mcp', singleMcp.row.serverId, enabled),
                  )
                }
                onWithdrawApproval={() => actions.mcpWithdrawApproval(singleMcp.row.serverId)}
                onConnect={() => flow.handleConnectServer(singleMcp.row.serverId)}
                onOpenMcp={(serverId) => onOpenItem('mcp', serverId)}
              />
            ) : (
              <PluginCapabilitiesTabs
                plugin={plugin}
                detail={detail}
                name={name}
                items={page.items}
                agentRows={extensions.agents.agents?.agents ?? []}
                connected={connected}
                pluginBusy={pluginBusy}
                duplicating={flow.duplicating}
                busy={busy}
                mcpBusyId={extensions.mcp.busyId}
                mcpIssues={extensions.mcp.issues}
                actions={actions}
                onOpen={onOpenItem}
                onDuplicate={flow.duplicateItem}
                onPatch={page.setItemEnabled}
                presets={page.presets}
                hasSettings={hasSettings}
                openSettings={focus === 'config'}
                configure={pluginMutations.configure}
                onReplace={page.replace}
              />
            )}
            <PluginDiagnostics
              label={t('extensions.plugins.page.diagnostics')}
              diagnostics={
                plugin.id === USER_PLUGIN_ID
                  ? [...plugin.diagnostics, ...extensions.agents.diagnostics]
                  : plugin.diagnostics
              }
            />
          </>
        ) : null}
        {!plugin ? (
          <div className="flex flex-col gap-4">
            <PluginPreinstallSummary
              catalogEntry={catalogEntry}
              preview={slot?.preview ?? null}
              language={page.language}
              loading={
                slot?.step === 'loading' ||
                slot?.step === 'localCheck' ||
                Boolean(slot?.previewLoading)
              }
            />
            <QuietSecurityNote name={name} />
          </div>
        ) : null}
        <PluginMetadataFooter
          plugin={plugin}
          detail={detail}
          catalogEntry={catalogEntry}
          preview={slot?.preview ?? null}
          mcpTransport={singleMcp?.row.transport ?? singleMcp?.config?.transport ?? null}
        />
        {plugin ? (
          <PluginUninstallDialog
            name={uninstalling ? name : null}
            onCancel={() => setUninstalling(false)}
            onConfirm={() => {
              setUninstalling(false);
              void pluginMutations.uninstall(plugin.id).then((ok) => {
                if (!ok) return;
                showToast({ kind: 'info', text: t('extensions.plugins.uninstalled', { name }) });
                onBack();
              });
            }}
          />
        ) : null}
        {appDelete.dialog}
      </PluginSubpageShell>
    );
  };

  if (flow.connectTarget !== null) {
    const target = flow.connectTarget;
    return (
      <PluginConnectSession
        key={`${target.pluginId}:${target.mode ?? 'add'}:${target.serverId ?? ''}:${target.forceReauth ? 'reauth' : ''}:${flow.sessionNonce}`}
        target={target}
        disabled={locked}
        focusConfig={focus === 'config'}
        onInstalled={flow.handleInstalled}
        onConnected={flow.handleConnected}
        onDeferredToSettings={flow.handleDeferredToSettings}
        {...(flow.canCancelConnect ? { onCancel: flow.handleCancelConnect } : {})}
        onBack={onBack}
      >
        {(slot) => renderFlow(slot)}
      </PluginConnectSession>
    );
  }
  return renderFlow(null);
}
