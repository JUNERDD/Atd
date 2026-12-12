import { Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Skeleton } from '@atd/ui/components/skeleton';
import {
  FieldsPlaceholder,
  LoadingPlaceholder,
  TextPlaceholder,
} from '../../components/loading-placeholder';
import {
  ExtensionDetailFields,
  ExtensionDetailSection,
  ExtensionLoadError,
  LabelPlaceholder,
  type DetailField,
} from './extension-detail-fields';
import { McpAccessFacts } from './extension-mcp-access';
import { McpStatusSection } from './extension-mcp-status';
import { draftFromConfig, EMPTY_MCP_DRAFT, type McpUpsertInput } from './extension-mcp-draft';
import { McpEditor } from './extension-mcp-editor';
import type { ExtensionMcpConfig } from './extension-detail-rows';
import { ExtensionPage, type ExtensionPageBadge } from './extension-page';
import { ExtensionRemoveButton } from './extension-remove-dialog';
import type { ExtensionMcpRow } from './extension-rows';
import { PluginMcpToolsPanel } from './plugin-mcp-tools-panel';
import { useMcpConfig } from './use-mcp-config';
import { useMcpStateLabel } from './use-mcp-state-label';

type McpPageProps = {
  serverId: string | null;
  rows: readonly ExtensionMcpRow[];
  backLabel: string;
  connected: boolean;
  busy: boolean;
  /** Why the server's last connection step failed, until its next one. */
  issue: string | null;
  onBack: () => void;
  onUpsert: (input: McpUpsertInput) => Promise<boolean>;
  onConnect: (serverId: string) => void;
  onAuthStart: (serverId: string) => void;
  onRequestApproval: (serverId: string) => void;
  onWithdrawApproval: (serverId: string) => void;
  onStartAi: (target: string | null) => void;
  /** Copies a plugin's read-only server into Personal. */
  onDuplicate: () => void;
  /** Removes a Personal server once the confirmation is accepted. */
  onRemove: () => void;
};

/**
 * Settings in the record the form has no control for. Saving keeps them for the same kind of
 * transport (env vars and headers by name: their values never reach this page) and drops them
 * when the transport switches between stdio and HTTP, which the note says.
 */
function McpUnkeptSection({ config }: { config: ExtensionMcpConfig }) {
  const { t } = useTranslation('settings');
  const fields: DetailField[] = [
    ...(config.envNames.length
      ? [{ label: t('extensions.mcpPage.envVars'), value: config.envNames.join(', '), mono: true }]
      : []),
    ...(config.cwd
      ? [{ label: t('extensions.mcpPage.workingDirectory'), value: config.cwd, mono: true }]
      : []),
    ...(config.headerNames.length
      ? [
          {
            label: t('extensions.mcpPage.headers'),
            value: config.headerNames.join(', '),
            mono: true,
          },
        ]
      : []),
    ...(config.oauthScope
      ? [{ label: t('extensions.mcpPage.oauthScope'), value: config.oauthScope, mono: true }]
      : []),
    ...(config.redirectUri
      ? [{ label: t('extensions.mcpPage.redirectUri'), value: config.redirectUri, mono: true }]
      : []),
  ];
  if (!fields.length) return null;
  return (
    <ExtensionDetailSection label={t('extensions.mcpPage.unkeptSection')}>
      <ExtensionDetailFields fields={fields} />
      <p className="text-xs text-muted-foreground">{t('extensions.mcpPage.unkeptNote')}</p>
    </ExtensionDetailSection>
  );
}

/** A plugin server's connection as facts: it cannot be edited, only duplicated to Personal. */
function McpConnectionFacts({
  config,
  row,
}: {
  config: ExtensionMcpConfig | null;
  row?: ExtensionMcpRow | undefined;
}) {
  const { t } = useTranslation('settings');
  const transport = config?.transport ?? row?.transport ?? null;
  const endpoint = config
    ? config.transport === 'stdio'
      ? [config.command, ...config.args].filter(Boolean).join(' ')
      : config.url
    : (row?.endpoint ?? '');
  if (!transport && !endpoint) return null;
  const fields: DetailField[] = [
    ...(transport ? [{ label: t('extensions.transport'), value: transport, mono: true }] : []),
    ...(endpoint
      ? [
          {
            label: transport === 'stdio' ? t('extensions.command') : t('extensions.url'),
            value: endpoint,
            mono: true,
          },
        ]
      : []),
  ];
  return (
    <ExtensionDetailSection label={t('extensions.mcpPage.connectionSection')}>
      <ExtensionDetailFields fields={fields} />
    </ExtensionDetailSection>
  );
}

/**
 * One server's details: its status, then its connection prefilled from the configured record, with
 * Remove for a Personal server.
 */
function McpDetailsPage({ serverId, ...props }: McpPageProps & { serverId: string }) {
  const { t } = useTranslation('settings');
  const stateLabel = useMcpStateLabel();
  const row = props.rows.find((item) => item.serverId === serverId);
  const { loaded, retry } = useMcpConfig(row?.readOnly ? null : serverId, Boolean(row));
  const config = loaded && 'config' in loaded ? loaded.config : null;
  const tone: ExtensionPageBadge['tone'] =
    row?.state === 'error'
      ? 'error'
      : row?.disabled || row?.state === 'approval_required'
        ? 'off'
        : 'on';
  const badge = row ? { label: stateLabel(row.state), tone } : null;
  const status = (
    <McpStatusSection
      row={row}
      disabled={!props.connected}
      pending={props.busy}
      issue={props.issue}
      onConnect={() => props.onConnect(serverId)}
      onAuthStart={() => props.onAuthStart(serverId)}
      onRequestApproval={() => props.onRequestApproval(serverId)}
      onWithdrawApproval={() => props.onWithdrawApproval(serverId)}
    />
  );
  // A plugin's server shows its status and connection whether or not the user catalog has it.
  if (row?.readOnly)
    return (
      <ExtensionPage
        label={t('extensions.mcpPage.label')}
        title={serverId}
        badge={badge}
        description={t('extensions.mcpDetailDescription')}
        backLabel={props.backLabel}
        actions={
          <Button
            type="button"
            variant="glass"
            disabled={!props.connected || props.busy}
            onClick={props.onDuplicate}
          >
            <Copy data-icon="inline-start" />
            {t('extensions.plugins.item.duplicate')}
          </Button>
        }
      >
        {status}
        <McpConnectionFacts config={config} row={row} />
        {row.state === 'ready' && row.toolCount > 0 ? (
          <ExtensionDetailSection label={t('extensions.plugins.page.singleMcp.tools')}>
            <div className="plugin-flow-group">
              <PluginMcpToolsPanel
                serverId={serverId}
                revision={row.configRevision}
                toolCount={row.toolCount}
              />
            </div>
          </ExtensionDetailSection>
        ) : null}
        <McpAccessFacts />
      </ExtensionPage>
    );
  if (!config) {
    const failure = !loaded
      ? null
      : 'error' in loaded
        ? { message: loaded.error, retry }
        : { message: t('extensions.detailMissing') };
    return (
      <ExtensionPage
        label={t('extensions.mcpPage.label')}
        title={serverId}
        badge={badge}
        description={t('extensions.mcpDetailDescription')}
        backLabel={props.backLabel}
        loadingFooter={!failure}
      >
        {failure ? (
          <ExtensionLoadError
            message={failure.message}
            onRetry={'retry' in failure ? failure.retry : undefined}
          />
        ) : (
          <>
            {/* The status the editor opens with, then its connection and access groups while config loads. */}
            {status}
            <LoadingPlaceholder label={t('extensions.detailLoading')}>
              <div className="extension-page-body settings-groups">
                <section className="settings-group">
                  <header className="settings-group-header">
                    <div className="settings-group-heading">
                      <LabelPlaceholder width="long" />
                      <TextPlaceholder width="threeQuarters" />
                    </div>
                  </header>
                  <div className="settings-fields">
                    <div className="field-columns aligned-fields">
                      <div className="settings-field">
                        <TextPlaceholder width="third" className="w-full" />
                        <Skeleton className="h-8 w-full" />
                      </div>
                      <div className="settings-field">
                        <TextPlaceholder width="quarter" className="w-full" />
                        <div className="settings-field">
                          <Skeleton className="h-8 w-full" />
                          <TextPlaceholder size="xs" width="fourFifths" />
                        </div>
                      </div>
                    </div>
                    <FieldsPlaceholder count={1} />
                    <div className="settings-field">
                      <TextPlaceholder width="third" />
                      <Skeleton className="h-16 w-full" />
                    </div>
                  </div>
                </section>
                <section className="settings-group">
                  <header className="settings-group-header">
                    <div className="settings-group-heading">
                      <LabelPlaceholder width="short" />
                      <TextPlaceholder width="twoThirds" />
                    </div>
                  </header>
                  <div className="settings-fields">
                    <div className="settings-field">
                      <TextPlaceholder width="third" />
                      <div className="settings-field">
                        <Skeleton className="h-8 w-full" />
                        <TextPlaceholder size="xs" width="threeQuarters" />
                      </div>
                    </div>
                    <div className="flex min-w-0 items-center gap-4">
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <TextPlaceholder width="twoFifths" />
                        <TextPlaceholder size="xs" width="fourFifths" />
                      </div>
                      <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
                    </div>
                  </div>
                </section>
              </div>
            </LoadingPlaceholder>
          </>
        )}
      </ExtensionPage>
    );
  }
  return (
    <McpEditor
      serverId={serverId}
      initial={draftFromConfig(config)}
      takenIds={[]}
      saved={config}
      badge={badge}
      backLabel={props.backLabel}
      toolCount={row?.state === 'ready' ? row.toolCount : null}
      connected={props.connected}
      busy={props.busy}
      before={status}
      after={<McpUnkeptSection config={config} />}
      remove={
        <ExtensionRemoveButton
          name={serverId}
          label={t('extensions.remove')}
          title={t('extensions.removeTitle', { name: serverId })}
          description={t('extensions.removeDescription')}
          disabled={!props.connected || props.busy}
          onConfirm={props.onRemove}
        />
      }
      onBack={props.onBack}
      onUpsert={props.onUpsert}
      onStartAi={props.onStartAi}
    />
  );
}

/**
 * MCP server sub-page. `serverId` null is the add page; an id is that server's details with its
 * editable connection.
 */
export function McpPage(props: McpPageProps) {
  if (props.serverId !== null) return <McpDetailsPage {...props} serverId={props.serverId} />;
  return (
    <McpEditor
      serverId={null}
      initial={EMPTY_MCP_DRAFT}
      takenIds={props.rows.map((row) => row.serverId)}
      backLabel={props.backLabel}
      connected={props.connected}
      busy={props.busy}
      onBack={props.onBack}
      onUpsert={props.onUpsert}
      onStartAi={props.onStartAi}
    />
  );
}
