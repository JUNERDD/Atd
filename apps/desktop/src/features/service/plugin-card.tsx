import { Blocks, Box, FolderSymlink, RefreshCw, Settings2, Trash2, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginSummary } from '@atd/agent-contracts';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@atd/ui/components/alert-dialog';
import { Badge } from '@atd/ui/components/badge';
import { HighlightedText } from '@atd/ui/components/highlighted-text';
import { ItemMedia } from '@atd/ui/components/item';
import type { FieldsMatch } from '@atd/ui/lib/fuzzy-match';
import { ListCard } from '../../components/list-card';
import { ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import { ExtensionMenu, ExtensionRowActions } from './extension-row';
import {
  USER_PLUGIN_ID,
  pluginIncompatible,
  pluginNeedsReview,
  pluginSourceBadge,
} from './plugin-rows';
import { usePluginLabels } from './use-plugin-labels';

/** The icon a plugin shows: what the host plugins are, or a bundle for installed ones. */
export function PluginIcon({ plugin }: { plugin: Pick<PluginSummary, 'id' | 'origin'> }) {
  if (plugin.origin === 'installed') return <Blocks />;
  if (plugin.id === USER_PLUGIN_ID) return <UserRound />;
  return plugin.id.startsWith('builtin:') ? <Box /> : <FolderSymlink />;
}

/**
 * What keeps a plugin from working: its engine range rejects this app, it asks for more than the
 * user approved, it needs configuration, or it is turned off.
 */
export function PluginStateBadges({ plugin }: { plugin: PluginSummary }) {
  const { t } = useTranslation('settings');
  return (
    <>
      {pluginIncompatible(plugin) ? (
        <Badge variant="secondary">{t('extensions.plugins.incompatible')}</Badge>
      ) : null}
      {pluginNeedsReview(plugin) ? (
        <Badge variant="secondary">{t('extensions.plugins.needsReview')}</Badge>
      ) : null}
      {plugin.needsConfig ? (
        <Badge variant="secondary">{t('extensions.plugins.needsConfig')}</Badge>
      ) : null}
      {plugin.toggleable && plugin.enableable && !plugin.enabled ? (
        <Badge variant="secondary">{t('extensions.plugins.disabled')}</Badge>
      ) : null}
    </>
  );
}

/** Badges beside a plugin's name on its page: where it comes from, then its state. */
export function PluginBadges({ plugin }: { plugin: PluginSummary }) {
  const labels = usePluginLabels();
  const source = pluginSourceBadge(plugin);
  return (
    <>
      {source ? <Badge variant="outline">{labels.source(source)}</Badge> : null}
      <PluginStateBadges plugin={plugin} />
    </>
  );
}

/**
 * One plugin in the Extensions list, as a `ListCard`: its icon and name (with the source and
 * version of an installed plugin) over the description, and what it contributes at the foot beside
 * what keeps it from working. The switch (unless the plugin cannot be turned off; locked while
 * its engine range rejects this app) and More, when the plugin has Update, Configure or
 * Uninstall, sit at the top right. A click anywhere else on the card (and More › View details)
 * opens the plugin's page.
 */
export function PluginCard({
  plugin,
  match = null,
  connected,
  busy,
  onOpen,
  onEnabled,
  onUpdate,
  onConfigure,
  onUninstall,
}: {
  plugin: PluginSummary;
  /** Where a search marked the name and description. */
  match?: FieldsMatch<'name' | 'description'> | null;
  connected: boolean;
  /** A write for this plugin is running. */
  busy: boolean;
  onOpen: () => void;
  onEnabled: (enabled: boolean) => void;
  onUpdate: () => void;
  onConfigure: () => void;
  onUninstall: () => void;
}) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  const name = labels.name(plugin);
  const description = labels.description(plugin);
  const contents = labels.contents(plugin.counts);
  // The section already says where a host plugin comes from; an installed one names its source
  // and version.
  const badge = plugin.origin === 'installed' ? pluginSourceBadge(plugin) : null;
  const source = [
    badge ? labels.source(badge) : '',
    badge && plugin.version
      ? t('extensions.plugins.page.versionLabel', { version: plugin.version })
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const locked = !connected || busy;
  const menu =
    plugin.updatable || plugin.needsConfig || plugin.removable ? (
      <PluginMenu plugin={plugin} locked={locked} {...{ onUpdate, onConfigure, onUninstall }} />
    ) : null;
  return (
    <ListCard
      media={
        <ItemMedia variant="icon">
          <PluginIcon plugin={plugin} />
        </ItemMedia>
      }
      name={<HighlightedText text={name} ranges={match?.ranges.name} />}
      nameText={name}
      detail={source || undefined}
      actions={
        <ExtensionRowActions
          name={name}
          enabled={plugin.enabled}
          disabled={!connected || !plugin.enableable}
          pending={busy}
          showSwitch={plugin.toggleable}
          reserveMore={false}
          onEnabledChange={onEnabled}
          onDetails={onOpen}
          menu={menu}
        />
      }
      menu={menu ? <ExtensionMenu onDetails={onOpen} menu={menu} /> : null}
      description={
        description ? (
          <HighlightedText text={description} ranges={match?.ranges.description} />
        ) : (
          t('extensions.detailNoDescription')
        )
      }
      descriptionText={description}
      meta={contents}
      badges={<PluginStateBadges plugin={plugin} />}
      open={{ label: t('extensions.viewDetailsFor', { name }), onOpen }}
    />
  );
}

/** More's plugin actions: Update, Configure, then Uninstall apart from them. */
function PluginMenu({
  plugin,
  locked,
  onUpdate,
  onConfigure,
  onUninstall,
}: {
  plugin: PluginSummary;
  locked: boolean;
  onUpdate: () => void;
  onConfigure: () => void;
  onUninstall: () => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <>
      {plugin.updatable ? (
        <ItemMenuItem disabled={locked} onSelect={onUpdate}>
          <RefreshCw />
          {t('extensions.plugins.update')}
        </ItemMenuItem>
      ) : null}
      {plugin.needsConfig ? (
        <ItemMenuItem onSelect={onConfigure}>
          <Settings2 />
          {t('extensions.plugins.configure')}
        </ItemMenuItem>
      ) : null}
      {plugin.removable ? (
        <>
          {plugin.updatable || plugin.needsConfig ? <ItemMenuSeparator /> : null}
          <ItemMenuItem variant="destructive" disabled={locked} onSelect={onUninstall}>
            <Trash2 />
            {t('extensions.plugins.uninstall')}
          </ItemMenuItem>
        </>
      ) : null}
    </>
  );
}

/** Confirms uninstalling a plugin; `name` null keeps the dialog closed. */
export function PluginUninstallDialog({
  name,
  onCancel,
  onConfirm,
}: {
  name: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <AlertDialog
      open={name !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t('extensions.plugins.uninstallTitle', { name: name ?? '' })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t('extensions.plugins.uninstallDescription')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('extensions.cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {t('extensions.plugins.uninstall')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
