import { useTranslation } from 'react-i18next';
import {
  settingFields,
  type MarketplaceCatalogEntry,
  type PluginDetail,
  type PluginItem,
  type PluginSettings,
  type PluginSummary,
} from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import type { ExtensionMcpConfig } from './extension-detail-rows';
import type { ExtensionMcpRow } from './extension-rows';
import { PluginMcpServerRow } from './plugin-mcp-tools-panel';
import './plugin-page-flow.css';
import { mcpCanConnect, mcpNeedsApproval, useMcpStateLabel } from './use-mcp-state-label';
import { resolveSingleMcpOAuthState } from './use-service-mcp';

function resolveMcpServerTitle(
  itemTitle: string | undefined,
  pluginName: string,
  format: (base: string) => string,
): string {
  const base = itemTitle?.trim() || pluginName;
  return /(?:^|[^a-z])mcp(?:$|[^a-z])/i.test(base) ? base : format(base);
}

function endpointOf(config: ExtensionMcpConfig | null): string | null {
  if (!config) return null;
  if (config.transport === 'stdio') {
    const command = [config.command, ...config.args].filter(Boolean).join(' ').trim();
    return command || null;
  }
  return config.url.trim() || null;
}

/** Summarizes up to 3 non-secret values and reports whether any secret field is stored in Keychain. */
function inspectSettings(settings: PluginSettings | undefined): {
  nonSecretSummary: string | null;
  hasStoredSecret: boolean;
} {
  if (!settings) return { nonSecretSummary: null, hasStoredSecret: false };
  const { fields } = settingFields(settings.schema);
  const parts: string[] = [];
  let hasStoredSecret = false;
  for (const field of fields) {
    const entry = settings.values[field.key];
    if (field.control === 'text' && field.secret) {
      if (entry?.set === true) hasStoredSecret = true;
      continue;
    }
    if (!entry?.set || entry.value === undefined) continue;
    if (field.control === 'switch') {
      if (entry.value === true) parts.push(field.title);
    } else if (field.control === 'choice') {
      const matched = field.choices.find((choice) => choice.value === entry.value);
      parts.push(`${field.title}: ${matched?.label ?? String(entry.value)}`);
    } else {
      const value = String(entry.value).trim();
      if (value) parts.push(`${field.title}: ${value}`);
    }
  }
  return {
    nonSecretSummary: parts.length > 0 ? parts.slice(0, 3).join(' · ') : null,
    hasStoredSecret,
  };
}

/**
 * Scheme A 2-row grouped container for a single-MCP plugin: Row 1 reflects live plugin/server
 * state with honest OAuth account / connection status and actions (Re-authenticate, Disconnect,
 * Sign in, Edit credentials, Withdraw approval); Row 2 displays the live tool count and redacted
 * endpoint and expands an inline passive read-only tools panel when ready.
 */
export function ConnectedSingleMcpGroup({
  name,
  plugin,
  detail,
  catalogEntry,
  mcpRow,
  mcpConfig,
  mcpItem,
  mcpIssue,
  mcpBusy,
  locked,
  onReauthenticate,
  onDisconnect,
  onEditCredentials,
  onEnableMcpServer,
  onWithdrawApproval,
  onConnect,
  onOpenMcp,
}: {
  name: string;
  plugin: PluginSummary;
  detail: PluginDetail;
  catalogEntry: MarketplaceCatalogEntry | null;
  mcpRow: ExtensionMcpRow;
  mcpConfig: ExtensionMcpConfig | null;
  mcpItem: PluginItem | null;
  mcpIssue: string | null;
  mcpBusy: boolean;
  locked: boolean;
  onReauthenticate: () => void;
  onDisconnect: () => void;
  onEditCredentials: () => void;
  onEnableMcpServer: () => void;
  onWithdrawApproval: () => void;
  onConnect: () => void;
  onOpenMcp: (serverId: string) => void;
}) {
  const { t } = useTranslation('settings');
  const mcpStateLabel = useMcpStateLabel();

  const hasSettings = Boolean(detail.settings);
  const { isOauth, isAuthOptional, oauthSignedIn } = resolveSingleMcpOAuthState(
    catalogEntry,
    mcpRow,
    mcpConfig,
    mcpItem,
  );
  const isLocalApproved = mcpRow.approval === 'approved';
  const { nonSecretSummary, hasStoredSecret } = inspectSettings(detail.settings);
  const pluginOff = !plugin.enabled;
  const serverOff = plugin.enabled && mcpRow.disabled;

  let row1Label = t('extensions.plugins.page.singleMcp.connectionLabel');
  let connectionStatus: string;
  let connectionSubtitle: string | null = nonSecretSummary;
  if (pluginOff || serverOff) {
    connectionStatus = t('extensions.plugins.page.statusDisabled');
  } else if (plugin.needsConfig) {
    connectionStatus = t('extensions.plugins.needsConfig');
  } else if (mcpRow.state !== 'ready') {
    connectionStatus = mcpStateLabel(mcpRow.state);
  } else if (oauthSignedIn && mcpRow.oauthAccountLabel) {
    row1Label = t('extensions.plugins.page.singleMcp.accountLabel');
    connectionStatus = mcpRow.oauthAccountLabel;
    connectionSubtitle = nonSecretSummary;
  } else if (oauthSignedIn) {
    connectionStatus = t('extensions.plugins.page.singleMcp.oauthConnected');
    connectionSubtitle = nonSecretSummary ?? t('extensions.plugins.page.singleMcp.keychainStored');
  } else if (hasSettings) {
    connectionStatus = t('extensions.plugins.page.singleMcp.formConnected');
    connectionSubtitle =
      nonSecretSummary ??
      (hasStoredSecret ? t('extensions.plugins.page.singleMcp.keychainStored') : null);
  } else if (isLocalApproved) {
    connectionStatus = t('extensions.plugins.page.singleMcp.localApproved');
    connectionSubtitle = null;
  } else {
    connectionStatus = t('extensions.plugins.page.singleMcp.directConnected');
    connectionSubtitle = null;
  }

  const activeServer = !pluginOff && !serverOff && !plugin.needsConfig;
  const showOAuthActions = activeServer && oauthSignedIn;
  const showOptionalSignIn =
    activeServer &&
    isOauth &&
    isAuthOptional &&
    mcpRow.oauthSignedIn === false &&
    (mcpRow.state === 'ready' || mcpRow.state === 'disconnected');
  const showRow1Connect =
    activeServer &&
    mcpRow.state !== 'ready' &&
    mcpCanConnect(mcpRow.state) &&
    !mcpNeedsApproval(mcpRow.approval);
  const hasRow1Actions =
    serverOff ||
    showRow1Connect ||
    showOAuthActions ||
    showOptionalSignIn ||
    hasSettings ||
    isLocalApproved;

  const serverTitle = resolveMcpServerTitle(mcpItem?.title, name, (base) =>
    t('extensions.plugins.page.singleMcp.serverTitle', { name: base }),
  );
  const endpoint = mcpRow.endpoint ?? mcpItem?.mcp?.endpoint ?? endpointOf(mcpConfig);

  return (
    <div className="plugin-flow-group">
      <div className="plugin-flow-row">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">{row1Label}</p>
          <p
            className="mt-0.5 truncate text-sm font-medium text-foreground"
            title={connectionStatus}
          >
            {connectionStatus}
          </p>
          {connectionSubtitle ? (
            <p className="mt-0.5 truncate text-xs text-muted-foreground" title={connectionSubtitle}>
              {connectionSubtitle}
            </p>
          ) : null}
        </div>
        {hasRow1Actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {serverOff ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={locked || mcpBusy}
                aria-busy={mcpBusy || undefined}
                onClick={onEnableMcpServer}
              >
                {t('extensions.plugins.page.enable')}
              </Button>
            ) : null}
            {showRow1Connect ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={locked || mcpBusy}
                aria-busy={mcpBusy || undefined}
                onClick={onConnect}
              >
                {t('extensions.connect')}
              </Button>
            ) : null}
            {showOAuthActions ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={locked || mcpBusy}
                  onClick={onReauthenticate}
                >
                  {t('extensions.plugins.page.singleMcp.reauthenticate')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={locked || mcpBusy}
                  aria-busy={mcpBusy || undefined}
                  onClick={onDisconnect}
                >
                  {t('extensions.plugins.page.singleMcp.disconnect')}
                </Button>
              </>
            ) : showOptionalSignIn ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={locked || mcpBusy}
                onClick={onReauthenticate}
              >
                {t('extensions.plugins.page.singleMcp.signIn')}
              </Button>
            ) : null}
            {hasSettings ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={locked}
                onClick={onEditCredentials}
              >
                {t('extensions.plugins.page.singleMcp.editCredentials')}
              </Button>
            ) : null}
            {isLocalApproved ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={locked || mcpBusy}
                onClick={onWithdrawApproval}
              >
                {t('extensions.plugins.page.singleMcp.withdrawApproval')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <PluginMcpServerRow
        serverTitle={serverTitle}
        endpoint={endpoint}
        mcpRow={mcpRow}
        mcpIssue={mcpIssue}
        mcpBusy={mcpBusy}
        locked={locked}
        pluginOff={pluginOff}
        serverOff={serverOff}
        showRow1Connect={showRow1Connect}
        onConnect={onConnect}
        onOpenMcp={onOpenMcp}
      />
    </div>
  );
}
