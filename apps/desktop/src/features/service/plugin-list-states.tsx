import { Blocks, PackagePlus, Search, Unplug } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import { ExtensionLoadError, LabelPlaceholder } from './extension-detail-fields';
import { ExtensionGroup } from './extension-group';
import { ExtensionOpsPlaceholder } from './extension-ops-row';
import { BuiltinBackupNotices } from './extension-skill-builtin';
import { McpApprovalNotice } from './mcp-approval-notice';
import type { Extensions } from './use-extensions';

/** Top-level notices above the Installed list: MCP approval, built-in backups, and plugin load errors. */
export function PluginListBanners({
  extensions,
  hasPlugins,
}: {
  extensions: Extensions;
  hasPlugins: boolean;
}) {
  const { t } = useTranslation('settings');
  const { connected, plugins, skills, mcp, busy, mutations } = extensions;
  const replacedSkills = (skills.skills?.skills ?? []).flatMap(({ name, builtin }) =>
    builtin?.backupPath ? [{ name, id: builtin.id, backupPath: builtin.backupPath }] : [],
  );
  return (
    <>
      {mcp.mcp?.approvalNotice ? (
        <McpApprovalNotice disabled={!connected} onDismiss={() => mcp.dismissApprovalNotice()} />
      ) : null}
      <BuiltinBackupNotices
        skills={replacedSkills}
        disabled={!connected || busy !== null}
        onDismiss={(id) => void mutations.dismissBuiltinBackup(id)}
      />
      {hasPlugins && plugins.error ? (
        <ExtensionLoadError
          message={t('extensions.plugins.loadFailed', { message: plugins.error })}
          onRetry={() => plugins.refresh()}
        />
      ) : null}
    </>
  );
}

/**
 * The Installed list before its first read ends: one calm section title over grouped operations
 * row skeletons so loaded rows take the placeholders' places without layout shift.
 */
export function PluginListPlaceholder() {
  const { t } = useTranslation('settings');
  return (
    <LoadingPlaceholder label={t('extensions.listLoading')}>
      <div className="settings-extension-group">
        <LabelPlaceholder />
        <ExtensionOpsPlaceholder />
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * What the Installed list shows without extensions to list: a failed read (with Try again),
 * placeholder rows until the first read answers, a disconnected service, or none installed.
 */
export function PluginListUnlisted({
  error,
  loaded,
  disconnected,
  onRetry,
  onInstall,
  onCreate,
}: {
  error: string | null;
  /** The first read has answered. */
  loaded: boolean;
  disconnected: boolean;
  onRetry: () => void;
  onInstall: () => void;
  /** Create with AI: a task-panel session seeded with the `create-plugin` skill. */
  onCreate: () => void;
}) {
  const { t } = useTranslation('settings');
  if (error)
    return (
      <ExtensionLoadError
        message={t('extensions.plugins.loadFailed', { message: error })}
        onRetry={onRetry}
      />
    );
  if (!disconnected && !loaded) return <PluginListPlaceholder />;
  return (
    <ExtensionGroup
      title={t('extensions.title')}
      showTitle={false}
      loading={false}
      hasRows={false}
      empty={
        disconnected
          ? t('extensions.plugins.disconnectedTitle')
          : t('extensions.plugins.emptyTitle')
      }
      emptyDescription={
        disconnected
          ? t('extensions.plugins.disconnectedDescription')
          : t('extensions.plugins.emptyDescription')
      }
      emptyIcon={disconnected ? <Unplug /> : <Blocks />}
      emptyAction={
        disconnected ? null : (
          <>
            <Button type="button" variant="outline" size="sm" onClick={onInstall}>
              <PackagePlus data-icon="inline-start" />
              {t('extensions.plugins.installPlugin')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onCreate}>
              <Blocks data-icon="inline-start" />
              {t('extensions.plugins.createPlugin')}
            </Button>
          </>
        )
      }
    />
  );
}

/**
 * Empty state when Installed search or filters match nothing: offers searching the same query in
 * Explore when searching, plus resetting filters or clearing search.
 */
export function PluginListFilteredEmpty({
  query,
  hasActiveFilters,
  onResetFilters,
  onClearSearch,
  onJumpToExplore,
}: {
  query: string;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  onClearSearch: () => void;
  onJumpToExplore: () => void;
}) {
  const { t } = useTranslation('settings');
  const trimmed = query.trim();
  const searching = Boolean(trimmed);
  return (
    <ExtensionGroup
      title={t('extensions.title')}
      empty={
        searching
          ? t('extensions.plugins.emptyFiltered.noQueryMatches', { query: trimmed })
          : t('extensions.plugins.emptyFiltered.noFilterMatches')
      }
      loading={false}
      hasRows={false}
      showTitle={false}
      emptyIcon={<Search />}
      emptyAction={
        searching ? (
          <>
            <Button type="button" size="sm" onClick={onJumpToExplore}>
              {t('extensions.plugins.emptyFiltered.searchInExplore', { query: trimmed })}
            </Button>
            {hasActiveFilters ? (
              <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
                {t('extensions.filter.resetFilters')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={onClearSearch}>
              {t('extensions.clearSearch')}
            </Button>
          </>
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
            {t('extensions.filter.resetFilters')}
          </Button>
        )
      }
    />
  );
}
