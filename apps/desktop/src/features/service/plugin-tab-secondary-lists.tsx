import { useState } from 'react';
import { CircleAlert, Shield, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  PluginItem,
  PluginPreset,
  PluginSummary,
  SubagentPermissions,
} from '@atd/agent-contracts';
import { ItemContextMenu, ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import '../../components/open-row.css';
import { modelText, thinkingText } from '../commands/shortcut-names';
import { useSettingsSnapshot } from '../settings/use-settings';
import { AgentPermissionsDialog } from './extension-agent-permissions';
import { ExtensionRemoveDialog } from './extension-remove-dialog';
import { ExtensionMenu } from './extension-row';
import type { ExtensionAgentRow } from './extension-rows';
import './plugin-page-flow.css';
import type { PluginPlainKind } from './plugin-plain-kinds';
import type { PluginPresetRow } from './plugin-preset-rows';
import { TabRowSwitch } from './plugin-tab-lists';
import type { AgentMatch } from './use-extension-matches';

/** Scheme A hairline `.plugin-flow-group` list for a plugin page's Subagents tab. */
export function PluginTabAgentsList({
  title,
  rows,
  items,
  connected,
  busyId,
  duplicating,
  lockedReason,
  onOpen,
  onEnabled,
  onDuplicate,
  onPermissions,
  onDelete,
}: {
  title: string;
  rows: readonly ExtensionAgentRow[];
  items: readonly AgentMatch[];
  connected: boolean;
  busyId: string | null;
  duplicating: boolean;
  lockedReason: string | null;
  onOpen: (name: string) => void;
  onEnabled: (name: string, enabled: boolean) => void;
  onDuplicate?: ((kind: 'agent', name: string) => void) | undefined;
  onPermissions: (name: string, permissions: SubagentPermissions | null) => Promise<boolean>;
  onDelete: (name: string) => void;
}) {
  const { t } = useTranslation('settings');
  const [permissions, setPermissions] = useState<{ name: string; open: boolean } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const permissionsRow = permissions
    ? rows.find((row) => row.name === permissions.name)
    : undefined;

  return (
    <section aria-label={title}>
      <ul className="plugin-flow-group list-none">
        {items.map(({ row, description }) => {
          const rowBusy = busyId === row.name;
          const menu = (
            <>
              <ItemMenuItem onSelect={() => setPermissions({ name: row.name, open: true })}>
                <Shield />
                {t('extensions.agentPermissionsAction')}
              </ItemMenuItem>
              {row.readOnly ? null : (
                <>
                  <ItemMenuSeparator />
                  <ItemMenuItem
                    variant="destructive"
                    disabled={!connected || rowBusy}
                    onSelect={() => setDeleting(row.name)}
                  >
                    <Trash2 />
                    {t('extensions.delete')}
                  </ItemMenuItem>
                </>
              )}
            </>
          );
          return (
            <ItemContextMenu
              key={row.name}
              menu={<ExtensionMenu onDetails={() => onOpen(row.name)} menu={menu} />}
            >
              <li className="plugin-flow-row open-row">
                <button
                  type="button"
                  className="open-row-button"
                  aria-label={t('extensions.viewDetailsFor', { name: row.name })}
                  onClick={() => onOpen(row.name)}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground" title={row.name}>
                    {row.name}
                  </div>
                  {description ? (
                    <p
                      className="mt-0.5 truncate text-xs text-muted-foreground"
                      title={description}
                    >
                      {description}
                    </p>
                  ) : null}
                </div>
                <div data-slot="item-actions" className="flex shrink-0 items-center gap-3">
                  {row.readOnly && onDuplicate ? (
                    <button
                      type="button"
                      className="plugin-inline-link shrink-0 text-xs"
                      disabled={!connected || rowBusy || duplicating}
                      onClick={() => onDuplicate('agent', row.name)}
                    >
                      {t('extensions.plugins.item.duplicate')}
                    </button>
                  ) : null}
                  <TabRowSwitch
                    name={row.name}
                    enabled={row.enabled}
                    disabled={!connected}
                    pending={rowBusy}
                    lockedReason={lockedReason}
                    onEnabledChange={(enabled) => onEnabled(row.name, enabled)}
                  />
                </div>
              </li>
            </ItemContextMenu>
          );
        })}
      </ul>
      {permissionsRow ? (
        <AgentPermissionsDialog
          row={permissionsRow}
          open={permissions?.open ?? false}
          onOpenChange={(open) => setPermissions({ name: permissionsRow.name, open })}
          disabled={!connected}
          pending={busyId === permissionsRow.name}
          onSave={(value) => onPermissions(permissionsRow.name, value)}
        />
      ) : null}
      <ExtensionRemoveDialog
        name={deleting}
        title={t('extensions.deleteTitle', { name: deleting ?? '' })}
        description={t('extensions.deleteAgentDescription')}
        confirm={t('extensions.delete')}
        onCancel={() => setDeleting(null)}
        onConfirm={onDelete}
      />
    </section>
  );
}

/** Scheme A hairline `.plugin-flow-group` list for plain plugin item kinds (tools, hooks, etc.). */
export function PluginTabPlainList({
  plugin,
  kind,
  title,
  items,
  connected,
  lockedReason,
  onEnabled,
}: {
  plugin: Pick<PluginSummary, 'id' | 'app'>;
  kind: PluginPlainKind;
  title: string;
  items: readonly PluginItem[];
  connected: boolean;
  lockedReason: string | null;
  onEnabled: (item: PluginItem, enabled: boolean) => void;
}) {
  const switchable = !(kind === 'surface' && plugin.app);
  return (
    <section aria-label={title}>
      <ul className="plugin-flow-group list-none">
        {items.map((item) => {
          const displayName = item.title ?? item.name;
          return (
            <li key={item.name} className="plugin-flow-row">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-foreground" title={displayName}>
                  {displayName}
                </div>
                {item.description ? (
                  <p
                    className="mt-0.5 truncate text-xs text-muted-foreground"
                    title={item.description}
                  >
                    {item.description}
                  </p>
                ) : null}
              </div>
              {switchable ? (
                <TabRowSwitch
                  name={displayName}
                  enabled={item.itemEnabled}
                  disabled={!connected}
                  lockedReason={lockedReason}
                  onEnabledChange={(enabled) => onEnabled(item, enabled)}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Scheme A hairline `.plugin-flow-group` list for a plugin page's read-only model presets tab. */
export function PluginTabPresetsList({
  title,
  rows,
}: {
  title: string;
  rows: readonly PluginPresetRow[];
}) {
  const { t } = useTranslation('plugins');
  const { t: tCommands } = useTranslation('commands');
  const { t: tProviders } = useTranslation('providers');
  const aliases = useSettingsSnapshot().snapshot?.aliases;
  const mapping = ({ model, thinkingLevel }: PluginPreset) =>
    [
      model && t('presets.model', { model: modelText(model, tCommands, aliases) }),
      thinkingLevel &&
        t('presets.thinking', { level: thinkingText(thinkingLevel, tCommands, tProviders) }),
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <ul className="plugin-flow-group list-none">
        {rows.map(({ preset, title: name, description }) => {
          const summary = mapping(preset);
          return (
            <li key={preset.name} className="plugin-flow-row">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-foreground" title={name}>
                  {name}
                </div>
                {description ? (
                  <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
                ) : null}
                {summary ? <p className="mt-0.5 text-xs text-muted-foreground">{summary}</p> : null}
                {preset.problems.length ? (
                  <p className="settings-inline-error mt-1" role="alert">
                    <CircleAlert aria-hidden="true" />
                    <span>
                      {preset.problems
                        .map((problem) =>
                          t(`presets.problem.${problem.field}`, { value: problem.value }),
                        )
                        .join(' ')}
                    </span>
                  </p>
                ) : null}
              </div>
              {preset.effective ? null : (
                <span className="shrink-0 text-xs text-muted-foreground">{t('presets.off')}</span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">{t('presets.note')}</p>
    </section>
  );
}
