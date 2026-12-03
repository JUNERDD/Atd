import { Blocks, PackagePlus, Search, Unplug } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { ListCardGridPlaceholder } from '../../components/list-card';
import { LoadingPlaceholder } from '../../components/loading-placeholder';
import { ExtensionLoadError, LabelPlaceholder } from './extension-detail-fields';
import { ExtensionGroup } from './extension-group';

/**
 * The plugin list before its first read (and until the Extensions lists' first reads end, so the
 * cards show with the filter tabs): one section as the list lays them out, its title over plugin
 * cards, so the cards that arrive take the placeholders' places.
 */
export function PluginListPlaceholder() {
  const { t } = useTranslation('settings');
  return (
    <LoadingPlaceholder label={t('extensions.listLoading')}>
      <div className="settings-extension-group">
        <LabelPlaceholder />
        <ListCardGridPlaceholder media="ring" />
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * What the plugin list says without plugins to list: a failed read (with Try again), placeholder
 * cards until the first read answers (which covers the connecting service too), a disconnected
 * service, or none installed (with Install plugin and Create plugin, the Add menu's two ways to a
 * plugin).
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

/** A search of the plugins that matched nothing, with Clear search. */
export function PluginListNoMatches({ query, onClear }: { query: string; onClear: () => void }) {
  const { t } = useTranslation('settings');
  return (
    <ExtensionGroup
      title={t('extensions.title')}
      empty={t('extensions.noMatchesTitle', { query: query.trim() })}
      emptyDescription={t('extensions.noMatchesDescription')}
      // Search needs the plugins listed, so this answers loaded data; a later read keeps it.
      loading={false}
      hasRows={false}
      showTitle={false}
      emptyIcon={<Search />}
      emptyAction={
        <Button type="button" variant="outline" size="sm" onClick={onClear}>
          {t('extensions.clearSearch')}
        </Button>
      }
    />
  );
}
