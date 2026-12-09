import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginDetail } from '@atd/agent-contracts';
import { showToast } from '../../components/toast-store';
import { useOpenSettingsCommand, useSettingsNavigation } from '../settings/settings-navigation';
import type { ExtensionCommandRow } from './extension-commands';
import { serviceApi } from './extension-writes';
import { invalidatePluginQueries, type PluginConnectTarget } from './plugin-connect-ops';
import { resolveInstalledConnectTarget } from './plugin-connect-session';
import type { Extensions } from './use-extensions';
import type { usePluginPageState } from './use-plugin-page-state';
import { resolveSingleMcpOAuthState } from './use-service-mcp';

/**
 * What a plugin's item rows do, shared by plugin pages and search results: switches (routed by
 * `useExtensions` to the store that keeps them), subagent permissions, built-in restore, deleting
 * Personal skills, subagents and MCP servers, MCP connection steps and launch approvals, and
 * commands, which open in the Commands section.
 */
export function usePluginItemActions(extensions: Extensions) {
  const navigate = useSettingsNavigation();
  const showCommand = useOpenSettingsCommand();
  const { mutations, mcp } = extensions;

  /** A command not yet in the agent snapshot opens the Commands list instead of its editor. */
  const openCommand = (row: ExtensionCommandRow) =>
    row.id ? showCommand(row.id) : navigate('commands');
  return {
    openCommand,
    setItemEnabled: extensions.setItemEnabled,
    setServiceItemEnabled: extensions.setServiceItemEnabled,
    setAgentPermissions: mutations.setAgentPermissions,
    restoreBuiltin: mutations.restoreBuiltin,
    mcpConnect: (serverId: string) => void mcp.connect(serverId),
    mcpAuthStart: (serverId: string) => void mcp.authStart(serverId),
    mcpAuthComplete: (serverId: string, input: string) => void mcp.authComplete(serverId, input),
    mcpLogout: (serverId: string) => mcp.logout(serverId),
    mcpRequestApproval: (serverId: string) => void mcp.requestApproval(serverId),
    mcpWithdrawApproval: (serverId: string) => void mcp.withdrawApproval(serverId),
    deleteSkill: (name: string) => void mutations.deleteSkill(name),
    deleteAgent: (name: string) => void mutations.deleteAgent(name),
    removeServer: (serverId: string) => void mutations.mcpRemove(serverId),
  };
}

export type PluginItemActions = ReturnType<typeof usePluginItemActions>;

type PluginPageState = ReturnType<typeof usePluginPageState>;

/**
 * Orchestrates `ExtensionPluginPage`'s in-page connect session overrides, forced OAuth
 * re-authentication (including cancel recovery via `mcpConnect`), explicit disconnect/logout
 * (with cold-start probe suppression and toast), and enable/disable state transitions.
 */
export function usePluginPageConnect({
  pluginId,
  focus,
  page,
  extensions,
  actions,
  loggedOutIds,
  onAddedInVisit,
  onSetLoggedOut,
  onClearLoggedOut,
}: {
  pluginId: string;
  focus?: 'config' | undefined;
  page: PluginPageState;
  extensions: Extensions;
  actions: PluginItemActions;
  loggedOutIds: ReadonlySet<string>;
  onAddedInVisit: () => void;
  onSetLoggedOut: (serverId: string, loggedOut: boolean) => void;
  onClearLoggedOut: () => void;
}) {
  const { t } = useTranslation('settings');
  const [pinnedTarget, setPinnedTarget] = useState<PluginConnectTarget | null>(null);
  const [manualTarget, setManualTarget] = useState<PluginConnectTarget | null>(null);
  const [dismissedFocusConfig, setDismissedFocusConfig] = useState(false);
  const [dismissedLiveConfig, setDismissedLiveConfig] = useState(false);
  const [sessionNonce, setSessionNonce] = useState(0);
  const [recoveringReauthId, setRecoveringReauthId] = useState<string | null>(null);

  const { plugin, detail, catalogEntry, singleMcp, name } = page;
  const installed = plugin?.origin === 'installed';

  const resetSessionOverrides = (dismissLive: boolean) => {
    setPinnedTarget(null);
    setManualTarget(null);
    setDismissedFocusConfig(true);
    setDismissedLiveConfig(dismissLive);
  };

  const openManualTarget = (next: PluginConnectTarget) => {
    setPinnedTarget(null);
    setDismissedLiveConfig(false);
    setSessionNonce((n) => n + 1);
    setManualTarget(next);
  };

  const liveConnectTarget: PluginConnectTarget | null = page.knownUninstalled
    ? { pluginId, mode: 'add' }
    : plugin && detail
      ? resolveInstalledConnectTarget(plugin, detail, catalogEntry, page.mcpServers, loggedOutIds)
      : null;
  const suppressedLiveConfig =
    dismissedLiveConfig && singleMcp !== null && liveConnectTarget?.mode === 'config';
  const activeConnectTarget =
    pinnedTarget ??
    (recoveringReauthId !== null || (plugin && !plugin.enabled) || suppressedLiveConfig
      ? null
      : liveConnectTarget);
  const focusConfigTarget: PluginConnectTarget | null =
    focus === 'config' &&
    !dismissedFocusConfig &&
    plugin !== null &&
    singleMcp !== null &&
    Boolean(detail?.settings)
      ? { pluginId: plugin.id, mode: 'config', serverId: singleMcp.row.serverId }
      : null;
  const connectTarget = manualTarget ?? focusConfigTarget ?? activeConnectTarget;
  const canCancelConnect = manualTarget !== null || focusConfigTarget !== null;

  const primaryMcp =
    singleMcp ??
    (page.items.mcp.length === 1 && page.items.mcp[0]
      ? {
          row: page.items.mcp[0].row,
          config: null,
          item:
            detail?.items.find(
              (i) => i.kind === 'mcp' && i.name === page.items.mcp[0]?.row.serverId,
            ) ?? null,
        }
      : null);
  const primaryOAuth = primaryMcp
    ? resolveSingleMcpOAuthState(catalogEntry, primaryMcp.row, primaryMcp.config, primaryMcp.item)
    : null;

  return {
    installed,
    pinnedTarget,
    connectTarget,
    canCancelConnect,
    sessionNonce,
    recoveringReauthId,
    primaryMcp,
    canManageOAuth: (hasActiveSlot: boolean) =>
      primaryMcp !== null &&
      Boolean(plugin?.enabled) &&
      !primaryMcp.row.disabled &&
      !plugin?.needsConfig &&
      Boolean(primaryOAuth?.oauthSignedIn) &&
      !hasActiveSlot &&
      recoveringReauthId === null,
    canOptionalSignIn: (hasActiveSlot: boolean) =>
      primaryMcp !== null &&
      Boolean(plugin?.enabled) &&
      !primaryMcp.row.disabled &&
      !plugin?.needsConfig &&
      Boolean(primaryOAuth?.isOauth && primaryOAuth.isAuthOptional) &&
      primaryMcp.row.oauthSignedIn === false &&
      (primaryMcp.row.state === 'ready' || primaryMcp.row.state === 'disconnected') &&
      !hasActiveSlot &&
      recoveringReauthId === null,
    setEnabled: (enabled: boolean) => {
      if (!plugin) return;
      if (!enabled) resetSessionOverrides(false);
      else {
        onClearLoggedOut();
        setDismissedLiveConfig(false);
      }
      extensions.setPluginEnabled(plugin.id, enabled, page.replace);
    },
    openEditCredentials: () => {
      if (!plugin) return;
      openManualTarget({
        pluginId: plugin.id,
        mode: 'config',
        ...(singleMcp ? { serverId: singleMcp.row.serverId } : {}),
      });
    },
    openReauthenticate: (serverId: string) => {
      if (!plugin) return;
      openManualTarget({ pluginId: plugin.id, mode: 'auth', serverId, forceReauth: true });
    },
    handleDisconnect: (serverId: string) => {
      onSetLoggedOut(serverId, true);
      void actions.mcpLogout(serverId).then((ok) => {
        if (ok) {
          showToast({
            kind: 'info',
            text: t('extensions.plugins.page.singleMcp.disconnectedToast', { name }),
          });
        } else {
          onSetLoggedOut(serverId, false);
        }
      });
    },
    handleConnectServer: (serverId: string) => {
      onSetLoggedOut(serverId, false);
      actions.mcpConnect(serverId);
    },
    handleCancelConnect: () => {
      const reauthId = manualTarget?.forceReauth ? manualTarget.serverId : undefined;
      resetSessionOverrides(!reauthId);
      if (!reauthId) return;
      setRecoveringReauthId(reauthId);
      void Promise.resolve()
        .then(() => serviceApi().mcpConnect(reauthId))
        .catch(() => undefined)
        .finally(() => {
          void invalidatePluginQueries().finally(() => {
            setRecoveringReauthId((current) => (current === reauthId ? null : current));
          });
        });
    },
    handleInstalled: (next: PluginDetail) => {
      if (!installed) onAddedInVisit();
      if (!manualTarget && !focusConfigTarget && connectTarget) {
        setPinnedTarget((current) => current ?? connectTarget);
      }
      page.replace(next);
    },
    handleConnected: () => {
      onClearLoggedOut();
      resetSessionOverrides(false);
    },
    handleDeferredToSettings: () => resetSessionOverrides(false),
  };
}
