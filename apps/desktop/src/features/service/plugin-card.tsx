import type { ReactNode } from 'react';
import {
  AppWindow,
  Blocks,
  Box,
  FolderSymlink,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Trash2,
  UserRound,
} from 'lucide-react';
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
import { ListCard, type ListCardOpenGesture } from '../../components/list-card';
import { ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import { AppIcon } from '../apps/app-icon';
import { ExtensionMenu, ExtensionRowActions } from './extension-row';
import { usePluginAppLabels, type PluginListApp } from './plugin-list-app-labels';
import { PluginAppMore } from './plugin-list-app-menu';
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
 * What makes a card an app's (C38 §10): the app as `/v1/apps` lists it (or its plugin, until that
 * list answers), its Kind=App menu (`PluginAppMenu`) and the drag that pins it to the desktop.
 */
export interface PluginCardApp extends PluginListApp {
  menu: ReactNode;
  gesture?: ListCardOpenGesture | undefined;
}

type PluginCardProps = {
  /** Where a search marked the name and description. */
  match?: FieldsMatch<'name' | 'description'> | null;
  connected: boolean;
  /** A write for this plugin or app is running. */
  busy: boolean;
  /** Opens the plugin's page, or the app's. */
  onOpen: () => void;
  onEnabled: (enabled: boolean) => void;
} & (
  | {
      plugin: PluginSummary;
      app?: undefined;
      onUpdate: () => void;
      onConfigure: () => void;
      onUninstall: () => void;
    }
  /** An app: its plugin once it is one and the list has it, else null. */
  | { plugin: PluginSummary | null; app: PluginCardApp }
);

/**
 * One plugin in the Extensions list, as a `ListCard`: its icon and name (with the source and
 * version of an installed plugin) over the description, and what it contributes at the foot beside
 * what keeps it from working. The switch (unless the plugin cannot be turned off; locked while
 * its engine range rejects this app) and More, when the plugin has Update, Configure or
 * Uninstall, sit at the top right. A click anywhere else on the card (and More › View details)
 * opens the plugin's page.
 *
 * An app (`app`) shows its own icon (the generic app icon until the app list answers) and name,
 * "Agent · v4", its window and what its plugin holds, and its Kind=App menu in More; the card
 * opens the app's page and drags out to pin the app. Until
 * its migration finished it has no switch and says so in an amber badge (and, as before, that a
 * permission waits); a migrated one switches and reads its state as its plugin does.
 */
export function PluginCard(props: PluginCardProps) {
  const { plugin, match = null, connected, busy, onOpen, onEnabled } = props;
  const { t } = useTranslation('settings');
  const { t: tApps } = useTranslation('apps');
  const labels = usePluginLabels();
  const appLabels = usePluginAppLabels();
  const app = props.app;
  const name = props.app ? props.app.name : labels.name(props.plugin);
  const description = props.app ? props.app.description : labels.description(props.plugin);
  // The section already says where a host plugin comes from; an installed one names its source
  // and version.
  const badge = plugin?.origin === 'installed' ? pluginSourceBadge(plugin) : null;
  const source = app
    ? appLabels.source(app.version)
    : [
        badge ? labels.source(badge) : '',
        badge && plugin?.version
          ? t('extensions.plugins.page.versionLabel', { version: plugin.version })
          : '',
      ]
        .filter(Boolean)
        .join(' · ');
  let menu: ReactNode = null;
  if (props.app) menu = props.app.menu;
  else if (props.plugin.updatable || props.plugin.needsConfig || props.plugin.removable) {
    const { onUpdate, onConfigure, onUninstall } = props;
    const locked = !connected || busy;
    menu = (
      <PluginMenu
        plugin={props.plugin}
        locked={locked}
        {...{ onUpdate, onConfigure, onUninstall }}
      />
    );
  }
  const unmigrated = app?.migrated === false;
  return (
    <ListCard
      media={
        props.app && props.app.revision !== null ? (
          <AppIcon appId={props.app.id} revision={props.app.revision} size="md" />
        ) : props.app ? (
          // The generic app icon until the app list brings the app's own.
          <ItemMedia variant="icon">
            <AppWindow />
          </ItemMedia>
        ) : (
          <ItemMedia variant="icon">
            <PluginIcon plugin={props.plugin} />
          </ItemMedia>
        )
      }
      name={<HighlightedText text={name} ranges={match?.ranges.name} />}
      nameText={name}
      detail={source || undefined}
      actions={
        <ExtensionRowActions
          name={name}
          enabled={plugin?.enabled ?? false}
          disabled={!connected || !plugin?.enableable}
          pending={busy}
          showSwitch={Boolean(plugin?.toggleable) && !unmigrated}
          reserveMore={false}
          onEnabledChange={onEnabled}
          onDetails={onOpen}
          // An app's menu leads with Open, so it is the whole More rather than after View details.
          trailing={app ? <PluginAppMore name={name} menu={menu} /> : undefined}
          menu={app ? undefined : menu}
        />
      }
      menu={app ? menu : menu ? <ExtensionMenu onDetails={onOpen} menu={menu} /> : null}
      description={
        description ? (
          <HighlightedText text={description} ranges={match?.ranges.description} />
        ) : (
          t('extensions.detailNoDescription')
        )
      }
      descriptionText={description || undefined}
      meta={props.app ? appLabels.contents(plugin) : labels.contents(props.plugin.counts)}
      badges={
        unmigrated ? (
          <>
            <Badge variant="status" tone="amber">
              <ShieldAlert data-icon="inline-start" />
              {tApps('extensions.migrationNotFinished')}
            </Badge>
            {app?.waiting ? <Badge variant="secondary">{tApps('settings.waiting')}</Badge> : null}
          </>
        ) : plugin ? (
          <PluginStateBadges plugin={plugin} />
        ) : null
      }
      open={{
        label: t('extensions.viewDetailsFor', { name }),
        onOpen,
        gesture: props.app?.gesture,
      }}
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
