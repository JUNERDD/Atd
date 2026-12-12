import {
  Blocks,
  Box,
  FolderSymlink,
  Info,
  RefreshCw,
  Settings2,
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
import { Switch } from '@atd/ui/components/switch';
import { cn } from '@atd/ui/lib/utils';
import { ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import type { ExtensionAttention, ExtensionAttentionCode } from './extension-filter-model';
import {
  USER_PLUGIN_ID,
  pluginIncompatible,
  pluginNeedsReview,
  pluginSourceBadge,
} from './plugin-rows';
import { usePluginLabels } from './use-plugin-labels';

type PluginAttentionCode = Exclude<ExtensionAttentionCode, 'unmigrated'>;

const ATTENTION_LABEL_KEY = {
  incompatible: 'extensions.plugins.attention.incompatibleLabel',
  review: 'extensions.plugins.attention.reviewLabel',
  config: 'extensions.plugins.attention.configLabel',
  auth: 'extensions.plugins.attention.authLabel',
  approval: 'extensions.plugins.attention.approvalLabel',
} as const satisfies Record<PluginAttentionCode, string>;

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

/** Shared Rhea 32x20 toggle switch for Installed operations rows, preserving focus while busy. */
export function OpsRowSwitch({
  name,
  enabled,
  disabled,
  pending,
  onEnabledChange,
}: {
  name: string;
  enabled: boolean;
  disabled: boolean;
  pending: boolean;
  onEnabledChange: (enabled: boolean) => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <Switch
      aria-label={t('extensions.enableFor', { name })}
      aria-disabled={pending || undefined}
      aria-busy={pending || undefined}
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      checked={enabled}
      disabled={disabled}
      onCheckedChange={(checked) => {
        if (!pending) onEnabledChange(checked);
      }}
    />
  );
}

/** Quiet inline dot + status label for actionable attention states or available catalog updates. */
export function OpsStatusIndicator({
  attention,
  availableUpdateVersion = null,
}: {
  attention: ExtensionAttention | null;
  availableUpdateVersion?: string | null;
}) {
  const { t } = useTranslation('settings');
  if (attention && attention.code !== 'unmigrated') {
    const isIncompatible = attention.code === 'incompatible';
    return (
      <span
        className={cn(
          'inline-flex shrink-0 items-center gap-1 text-xs',
          isIncompatible ? 'text-destructive' : 'text-status-amber',
        )}
      >
        <span
          className="extension-status-dot"
          data-tone={isIncompatible ? 'red' : 'amber'}
          aria-hidden
        />
        {t(ATTENTION_LABEL_KEY[attention.code])}
      </span>
    );
  }
  if (availableUpdateVersion) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-status-blue">
        <span className="extension-status-dot" data-tone="blue" aria-hidden />
        {t('extensions.plugins.attention.updateVersion', { version: availableUpdateVersion })}
      </span>
    );
  }
  return null;
}

/** Shared More & right-click menu items for an installed non-app plugin row. */
export function PluginOpsMenu({
  plugin,
  locked,
  onOpen,
  onUpdate,
  onConfigure,
  onUninstall,
}: {
  plugin: PluginSummary;
  locked: boolean;
  onOpen: () => void;
  onUpdate: () => void;
  onConfigure: () => void;
  onUninstall: () => void;
}) {
  const { t } = useTranslation('settings');
  const hasExtra = plugin.updatable || plugin.needsConfig || plugin.removable;
  return (
    <>
      <ItemMenuItem onSelect={onOpen}>
        <Info />
        {t('extensions.viewDetails')}
      </ItemMenuItem>
      {hasExtra ? <ItemMenuSeparator /> : null}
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
