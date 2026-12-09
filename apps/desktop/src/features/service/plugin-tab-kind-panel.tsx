import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginItem, PluginItemKind } from '@atd/agent-contracts';
import type { MemorySnapshot } from '../../client/agent/bridge';
import type { PluginItemGroups } from './plugin-item-groups';
import { PluginMemoryGroup } from './plugin-memory-group';
import { isPlainKind } from './plugin-plain-kinds';
import type { PluginPresetRow } from './plugin-preset-rows';
import { PluginTabCommandsList, PluginTabSkillsList } from './plugin-tab-lists';
import { PluginTabMcpList } from './plugin-tab-mcp-row';
import {
  PluginTabAgentsList,
  PluginTabPlainList,
  PluginTabPresetsList,
} from './plugin-tab-secondary-lists';
import type { ExtensionItemKind } from './use-extension-route';

export type PluginTabGroupProps = Omit<
  ComponentProps<typeof PluginItemGroups>,
  'only' | 'titlePrefix'
>;

/** Renders one capability kind's Scheme A `.plugin-flow-group` panel inside `PluginItemTabs`. */
export function PluginTabKindPanel({
  kind,
  title,
  pluginName,
  snapshot,
  presets,
  duplicating,
  onDuplicate,
  groups,
}: {
  kind: PluginItemKind;
  title: string;
  pluginName: string;
  snapshot: MemorySnapshot | null;
  presets: readonly PluginPresetRow[];
  duplicating: boolean;
  onDuplicate?: ((kind: 'skill' | 'agent', name: string) => void) | undefined;
  groups: PluginTabGroupProps;
}) {
  const { t } = useTranslation('settings');
  const {
    plugin,
    items,
    agentRows,
    connected,
    busy,
    mcpBusyId,
    mcpIssues,
    detailItems,
    actions,
    onOpen,
    onPatch,
  } = groups;
  const lockedReason =
    plugin.toggleable && !plugin.enabled
      ? t('extensions.plugins.page.disabledByPlugin', { name: pluginName })
      : null;
  const itemOf = (itemKind: PluginItem['kind'], name: string) =>
    detailItems?.find((item) => item.kind === itemKind && item.name === name);
  const toggle = (itemKind: ExtensionItemKind, name: string, enabled: boolean) =>
    actions.setItemEnabled(
      {
        pluginId: plugin.id,
        origin: plugin.origin,
        kind: itemKind,
        name,
        localName: itemOf(itemKind, name)?.localName ?? null,
      },
      enabled,
      onPatch ? (value) => onPatch(itemKind, name, value) : undefined,
    );
  const busyName = (itemKind: 'agent' | 'mcp') => (busy?.kind === itemKind ? busy.name : null);

  if (kind === 'memory') return <PluginMemoryGroup snapshot={snapshot} showTitle={false} />;
  if (kind === 'preset') return <PluginTabPresetsList title={title} rows={presets} />;
  if (kind === 'skill') {
    return (
      <PluginTabSkillsList
        title={title}
        items={items.skills}
        connected={connected}
        busyId={busy?.kind === 'builtin' || busy?.kind === 'skill' ? busy.name : null}
        duplicating={duplicating}
        lockedReason={lockedReason}
        onOpen={(name) => onOpen('skill', name)}
        onEnabled={(name, enabled) => toggle('skill', name, enabled)}
        onDuplicate={onDuplicate}
        onRestore={actions.restoreBuiltin}
        onDelete={actions.deleteSkill}
      />
    );
  }
  if (kind === 'command') {
    return (
      <PluginTabCommandsList
        title={title}
        items={items.commands}
        connected={connected}
        lockedReason={lockedReason}
        onOpen={actions.openCommand}
        onEnabled={(row, enabled) =>
          actions.setServiceItemEnabled(
            {
              pluginId: plugin.id,
              kind: 'command',
              itemName: row.itemName,
              localName: itemOf('command', row.itemName)?.localName ?? null,
            },
            enabled,
            onPatch ? (value) => onPatch('command', row.itemName, value) : undefined,
          )
        }
      />
    );
  }
  if (kind === 'agent') {
    return (
      <PluginTabAgentsList
        title={title}
        rows={agentRows}
        items={items.agents}
        connected={connected}
        busyId={busyName('agent')}
        duplicating={duplicating}
        lockedReason={lockedReason}
        onOpen={(name) => onOpen('agent', name)}
        onEnabled={(name, enabled) => toggle('agent', name, enabled)}
        onDuplicate={onDuplicate}
        onPermissions={actions.setAgentPermissions}
        onDelete={actions.deleteAgent}
      />
    );
  }
  if (kind === 'mcp') {
    return (
      <PluginTabMcpList
        title={title}
        pluginName={pluginName}
        pluginEnabled={plugin.enabled}
        items={items.mcp}
        detailItems={detailItems}
        connected={connected}
        busyId={mcpBusyId ?? busyName('mcp')}
        busy={busy?.kind === 'plugin' && busy.id === plugin.id}
        issues={mcpIssues}
        lockedReason={lockedReason}
        onOpen={(serverId) => onOpen('mcp', serverId)}
        onConnect={actions.mcpConnect}
        onAuthStart={actions.mcpAuthStart}
        onAuthComplete={actions.mcpAuthComplete}
        onRequestApproval={actions.mcpRequestApproval}
        onWithdrawApproval={actions.mcpWithdrawApproval}
        onEnabled={(serverId, enabled) => toggle('mcp', serverId, enabled)}
        onRemove={actions.removeServer}
      />
    );
  }
  if (isPlainKind(kind)) {
    return (
      <PluginTabPlainList
        plugin={plugin}
        kind={kind}
        title={title}
        items={(detailItems ?? []).filter((item) => item.kind === kind)}
        connected={connected}
        lockedReason={lockedReason}
        onEnabled={(item, enabled) =>
          actions.setServiceItemEnabled(
            { pluginId: plugin.id, kind, itemName: item.name, localName: item.localName },
            enabled,
            onPatch ? (value) => onPatch(kind, item.name, value) : undefined,
          )
        }
      />
    );
  }
  return null;
}
