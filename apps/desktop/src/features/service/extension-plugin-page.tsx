import { useState } from 'react';
import { AppWindow, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginDetail, PluginSummary } from '@atd/agent-contracts';
import { Alert, AlertAction, AlertDescription } from '@atd/ui/components/alert';
import { Button } from '@atd/ui/components/button';
import { Switch } from '@atd/ui/components/switch';
import { ItemsPlaceholder, LoadingPlaceholder } from '../../components/loading-placeholder';
import { showToast } from '../../components/toast-store';
import { useAppDelete } from '../apps/use-app-delete';
import { hasPluginSettings } from '../plugins/surfaces/settings-surface';
import {
  ExtensionDetailFields,
  ExtensionDetailFieldsPlaceholder,
  ExtensionDetailStatus,
  ExtensionLoadError,
  type DetailField,
} from './extension-detail-fields';
import { ExtensionPage } from './extension-page';
import { PluginConsentAlerts } from './plugin-consent-alerts';
import { PluginDevelopmentCard, PluginReinstallAlert } from './plugin-development-card';
import { PluginDiagnostics } from './plugin-diagnostics';
import { PluginItemTabs } from './plugin-item-tabs';
import { PluginPermissionsSection } from './plugin-permissions-section';
import { presetRows } from './plugin-preset-rows';
import { PluginRuntimeBlock } from './plugin-runtime-block';
import { PluginSettingsTab } from './plugin-settings-tab';
import { PluginBadges, PluginUninstallDialog } from './plugin-card';
import {
  fetchableSource,
  pluginKindRows,
  pluginSourceBadge,
  pluginSourceText,
  USER_PLUGIN_ID,
} from './plugin-rows';
import { PluginStatusAlerts } from './plugin-status';
import type { Extensions } from './use-extensions';
import { useExtensionMatches } from './use-extension-matches';
import type { ExtensionItemKind } from './use-extension-route';
import type { PluginItemActions } from './use-plugin-item-actions';
import { usePluginDetail } from './use-plugin-detail';
import { usePluginLabels } from './use-plugin-labels';

/** Where an installed plugin came from, what it is, and when it arrived. */
function useMetadata(plugin: PluginSummary | null, detail: PluginDetail | null): DetailField[] {
  const { t, i18n } = useTranslation('settings');
  const labels = usePluginLabels();
  if (!plugin) return [];
  const badge = pluginSourceBadge(plugin);
  // An agent-built plugin's source is a task, not text to fetch again; its label says so.
  const fetchable = plugin.source ? fetchableSource(plugin.source) : null;
  const pinned = detail?.resolved?.commit ?? detail?.resolved?.version;
  const installedAt = plugin.installedAt ? new Date(plugin.installedAt) : null;
  const fields: (DetailField | null)[] = [
    badge
      ? {
          label: t('extensions.plugins.page.source'),
          value: fetchable ? pluginSourceText(fetchable) : labels.source(badge),
          mono: Boolean(fetchable),
        }
      : null,
    plugin.version ? { label: t('extensions.plugins.page.version'), value: plugin.version } : null,
    plugin.format
      ? {
          label: t('extensions.plugins.page.format'),
          value: t(`extensions.plugins.format.${plugin.format}`),
        }
      : null,
    plugin.revision
      ? { label: t('extensions.plugins.page.revision'), value: plugin.revision, mono: true }
      : null,
    pinned ? { label: t('extensions.plugins.page.pinned'), value: pinned, mono: true } : null,
    plugin.license ? { label: t('extensions.plugins.page.license'), value: plugin.license } : null,
    installedAt && !Number.isNaN(installedAt.getTime())
      ? {
          label: t('extensions.plugins.page.installedAt'),
          value: installedAt.toLocaleString(i18n.resolvedLanguage),
        }
      : null,
  ];
  return fields.filter((field) => field !== null);
}

/**
 * One plugin's page: its switch and version in the heading, why it does less than it holds (its
 * engine range rejects this app, it asks for more than the user approved, or its last reinstall
 * from its source folder failed), where it came from, its runtime and development mode when it has
 * them, its permissions (with what an update changed and the calls waiting for an answer), then
 * what it contributes in one tab per kind (Commands, Skills, Subagents, MCP servers, and
 * Personal's Memory) and its settings in a Settings tab, with a note naming the kinds this version
 * does not use yet, then what could not be imported (for Personal, also the ~/.atd/agents files
 * that did not load). A newly installed plugin is off, so its page offers to turn it on unless it
 * cannot be. Items of a plugin that is off keep their own switches, locked until the plugin is on.
 * An app's plugin links to the app's own page (`onOpenApp`), with its versions and data, and its
 * Delete runs the app's delete (`useAppDelete`) where another plugin has Uninstall.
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
  focus?: 'config' | undefined;
  extensions: Extensions;
  actions: PluginItemActions;
  onBack: () => void;
  onOpenItem: (kind: ExtensionItemKind, name: string) => void;
  onUpdate: () => void;
  onOpenApp: () => void;
}) {
  const { t } = useTranslation('settings');
  const { t: tApps } = useTranslation('apps');
  const labels = usePluginLabels();
  const { connected, busy, pluginMutations } = extensions;
  const appDelete = useAppDelete(onBack);
  const { loaded, replace, setItemEnabled: patchItem, retry } = usePluginDetail(pluginId);
  const [uninstalling, setUninstalling] = useState(false);
  const detail = loaded && 'detail' in loaded ? loaded.detail : null;
  const listed = extensions.plugins.plugins?.find((plugin) => plugin.id === pluginId);
  // The list row carries a switch change before the service answers it.
  const plugin = detail
    ? { ...detail.plugin, enabled: listed?.enabled ?? detail.plugin.enabled }
    : (listed ?? null);
  const kindRows = pluginKindRows(detail?.items ?? [], plugin?.origin ?? 'host', {
    skills: extensions.skills.skills?.skills ?? [],
    agents: extensions.agents.agents?.agents ?? [],
    mcp: extensions.mcp.mcp?.servers ?? [],
  });
  // Personal commands are addressed by id (`name`, with `title` their display name); a plugin's
  // by its qualified name. The agent snapshot adds the command's icon.
  const commands = (detail?.items ?? [])
    .filter((item) => item.kind === 'command')
    .map((item) => {
      const known = extensions.commands.find(
        (command) =>
          command.pluginId === pluginId && (command.id === item.name || command.name === item.name),
      );
      return {
        pluginId,
        itemName: item.name,
        id: known?.id ?? null,
        name: known?.name ?? item.title ?? item.localName,
        description: known?.description ?? item.description,
        // The detail carries the switch; the snapshot follows once the service tells the app.
        enabled: item.itemEnabled,
        templateId: known?.templateId ?? null,
      };
    });
  const items = useExtensionMatches('', { ...kindRows, commands });
  const metadata = useMetadata(plugin, detail);
  const pluginBusy = busy?.kind === 'plugin' && busy.id === pluginId;
  const locked = !connected || pluginBusy;
  const name = plugin ? labels.name(plugin) : pluginId;
  const backLabel = t('extensions.plugins.page.back');

  if (!plugin || !detail) {
    const failed = loaded && 'error' in loaded ? loaded.error : null;
    return (
      <ExtensionPage label={name} title={name} backLabel={backLabel}>
        {failed !== null ? (
          <ExtensionLoadError message={failed} onRetry={retry} />
        ) : (
          // The plugin's facts over the rows of what it contributes.
          <LoadingPlaceholder label={t('extensions.detailLoading')} className="gap-5">
            <ExtensionDetailFieldsPlaceholder />
            <ItemsPlaceholder size="sm" />
          </LoadingPlaceholder>
        )}
      </ExtensionPage>
    );
  }

  const setEnabled = (enabled: boolean) => extensions.setPluginEnabled(plugin.id, enabled, replace);
  // Personal holds the one memory item; the Memory section owns its switch, the learning pause.
  const memory = detail.items.find((item) => item.kind === 'memory');
  const presets = presetRows(detail);
  const hasItems =
    items.commands.length + items.skills.length + items.agents.length + items.mcp.length > 0 ||
    Boolean(memory) ||
    presets.length > 0;
  const installed = plugin.origin === 'installed';
  const unused = labels.unused(plugin.counts);

  return (
    <ExtensionPage
      label={t('extensions.plugins.page.label')}
      title={name}
      titleExtra={
        <>
          {plugin.version ? (
            <span className="shrink-0 text-sm text-muted-foreground">
              {t('extensions.plugins.page.versionLabel', { version: plugin.version })}
            </span>
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <PluginBadges plugin={plugin} />
            {plugin.toggleable ? (
              <Switch
                aria-label={t('extensions.enableFor', { name })}
                aria-disabled={pluginBusy || undefined}
                aria-busy={pluginBusy || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                checked={plugin.enabled}
                disabled={!connected || !plugin.enableable}
                onCheckedChange={(enabled) => {
                  if (!pluginBusy) setEnabled(enabled);
                }}
              />
            ) : null}
          </div>
        </>
      }
      description={labels.description(plugin) || t('extensions.detailNoDescription')}
      backLabel={backLabel}
      actions={
        installed && (plugin.updatable || plugin.removable || plugin.app) ? (
          <>
            {plugin.app || plugin.removable ? (
              <Button
                type="button"
                variant="glass"
                disabled={locked || appDelete.busy(plugin.id)}
                onClick={() =>
                  plugin.app ? appDelete.confirm({ id: plugin.id, name }) : setUninstalling(true)
                }
              >
                <Trash2 data-icon="inline-start" />
                {plugin.app ? tApps('panel.delete') : t('extensions.plugins.uninstall')}
              </Button>
            ) : null}
            {plugin.updatable ? (
              <Button type="button" disabled={locked} onClick={onUpdate}>
                <RefreshCw data-icon="inline-start" />
                {t('extensions.plugins.update')}
              </Button>
            ) : null}
          </>
        ) : null
      }
    >
      <PluginStatusAlerts name={name} engine={plugin.engine} />
      {installed ? <PluginConsentAlerts plugin={plugin} name={name} connected={connected} /> : null}
      {detail.development ? (
        <PluginReinstallAlert name={name} development={detail.development} />
      ) : null}
      {installed && !plugin.enabled && plugin.enableable ? (
        <Alert>
          <AlertDescription>{t('extensions.plugins.page.enablePrompt', { name })}</AlertDescription>
          <AlertAction>
            <Button type="button" size="sm" disabled={locked} onClick={() => setEnabled(true)}>
              {t('extensions.plugins.page.enable')}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      <ExtensionDetailFields fields={metadata} />
      {plugin.app ? (
        <Button type="button" variant="link" size="xs" className="self-start" onClick={onOpenApp}>
          <AppWindow data-icon="inline-start" />
          {t('extensions.plugins.page.appDetails')}
        </Button>
      ) : null}
      {plugin.runtime ? (
        <PluginRuntimeBlock plugin={plugin} name={name} connected={connected} locked={pluginBusy} />
      ) : null}
      {detail.development ? (
        <PluginDevelopmentCard
          plugin={plugin}
          development={detail.development}
          connected={connected}
          locked={pluginBusy}
        />
      ) : null}
      {installed ? <PluginPermissionsSection pluginId={plugin.id} connected={connected} /> : null}
      {detail.items.some((item) => item.readOnly && item.kind !== 'memory') ? (
        <p className="settings-field-note">{t('extensions.plugins.page.readOnlyNote')}</p>
      ) : null}
      <PluginItemTabs
        plugin={plugin}
        items={items}
        agentRows={extensions.agents.agents?.agents ?? []}
        connected={connected}
        busy={busy}
        mcpBusyId={extensions.mcp.busyId}
        mcpIssues={extensions.mcp.issues}
        detailItems={detail.items}
        actions={actions}
        onOpen={onOpenItem}
        onPatch={patchItem}
        memory={Boolean(memory)}
        presets={presets}
        openSettings={focus === 'config'}
        settings={
          // A Settings tab when the plugin declares settings, asks for config values or brings an
          // enabled settings surface.
          hasPluginSettings(detail) ? (
            <PluginSettingsTab
              detail={detail}
              connected={connected}
              pending={pluginBusy}
              focus={focus === 'config'}
              configure={pluginMutations.configure}
              onReplace={replace}
            />
          ) : null
        }
      />
      {!hasItems ? <ExtensionDetailStatus text={t('extensions.plugins.page.noItems')} /> : null}
      {unused ? (
        <p className="settings-field-note">
          {t('extensions.plugins.page.unusedKinds', { kinds: unused })}
        </p>
      ) : null}
      <PluginDiagnostics
        label={t('extensions.plugins.page.diagnostics')}
        diagnostics={
          plugin.id === USER_PLUGIN_ID
            ? [...plugin.diagnostics, ...extensions.agents.diagnostics]
            : plugin.diagnostics
        }
      />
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
      {appDelete.dialog}
    </ExtensionPage>
  );
}
