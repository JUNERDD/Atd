import { BookOpen, Gauge, SquareSlash } from 'lucide-react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { rankByQuery } from '@atd/ui/lib/fuzzy-match';
import type { RunPolicy } from '../../client/agent/run-policy';
import type { Connection, ModelReference } from '../../client/providers/schema';
import type { ComposerEditorCommands } from '../composer-editor/editor-commands';
import { rankModels } from '../providers/model-match';
import { sortModels } from '../providers/model-order';
import { ProviderBrand } from '../providers/provider-brand';
import { useCatalogRefresh } from '../providers/use-catalog-refresh';
import { useModelContexts } from '../providers/use-model-contexts';
import { resolveSelectedThinkingLevel, useThinkingLevels } from '../providers/use-thinking-levels';
import type { CompactBlock } from '../agent/compaction/compact-availability';
import { withPolicyContext } from '../agent/panel-run';
import type { PanelAliasState } from '../agent/use-panel-aliases';
import { usePluginSlash } from '../plugins/host-view/slash-view';
import type { ExtensionSkillRow } from '../service/extension-rows';
import {
  QUICK_COMMANDS,
  isDrillCommand,
  type QuickCommand,
  type QuickCommandActions,
  type QuickCommandContext,
} from './quick-commands';
import { orderGroups, type QuickGroup, type QuickOption, type QuickView } from './quick-options';
import { compactDrill, contextDrill, modelAliasGroup } from './slash-drills';
import type { TriggerState } from './trigger';
import type { ServiceListView } from './use-service-lists';

export type SlashTrigger = Extract<TriggerState, { kind: 'slash' }>;

/** Enabled skills matching `query`, best first; a pick inserts one skill chip. */
function skillGroup(
  skills: ServiceListView<ExtensionSkillRow>,
  query: string,
  editor: ComposerEditorCommands,
  t: TFunction<'panel'>,
): QuickGroup {
  const enabled = skills.status === 'ready' ? skills.rows.filter((row) => row.enabled) : [];
  return {
    id: 'skills',
    heading: t('quickPanel.groups.skills'),
    icon: <BookOpen />,
    options: rankByQuery(enabled, query, (row) => ({
      title: row.name,
      description: row.description,
    })).map(({ item: row, match }): QuickOption => ({
      value: `skill:${row.name}`,
      score: match?.score,
      ranges: match?.ranges,
      icon: <BookOpen />,
      title: row.name,
      description: row.description || undefined,
      select: () => editor.insertChips([{ kind: 'skill', name: row.name }]),
    })),
  };
}

/**
 * Skills only: what an inline `/` lists in the composer and every `/` lists in command
 * instructions. A list still loading may yet match, so it is not reported as no match.
 */
export function skillsView(
  skills: ServiceListView<ExtensionSkillRow>,
  query: string,
  editor: ComposerEditorCommands,
  t: TFunction<'panel'>,
): QuickView {
  return {
    query,
    groups: [skillGroup(skills, query, editor, t)],
    empty:
      skills.status === 'loading'
        ? t('quickPanel.states.loading')
        : t('quickPanel.states.noSkillMatches'),
  };
}

/**
 * The `/` panel. A leading `/` lists quick and plugin commands and enabled skills, or the
 * `/model`, `/effort` and `/context` drill lists, the `/compact <focus>` row, or a plugin view
 * command's view (`usePluginSlash`); an inline `/` lists skills
 * only, since commands act on the whole draft. Model, context, and effort changes stay on this
 * draft's policy and never touch saved connection or alias defaults. Every drill pick clears the
 * trigger text.
 */
export function useSlashView({
  trigger,
  running,
  pending,
  editor,
  actions,
  policy,
  onPolicyChange,
  connections,
  model,
  aliasState,
  skills,
  compact,
}: {
  trigger: SlashTrigger | null;
  running: boolean;
  pending: boolean;
  editor: ComposerEditorCommands;
  actions: QuickCommandActions;
  policy: RunPolicy;
  onPolicyChange: (policy: RunPolicy) => void;
  connections: Connection[];
  model: ModelReference | null;
  aliasState?: PanelAliasState | undefined;
  skills: ServiceListView<ExtensionSkillRow>;
  /** Why the open task cannot be compacted now; null when it can. */
  compact: CompactBlock | null;
}): QuickView {
  const { t } = useTranslation('panel');
  const { t: tp } = useTranslation('providers');
  const shown = policy.model ?? model;
  // Levels load once a leading `/` opens; they gate `/effort` and fill its drill list.
  const leading = trigger?.placement === 'leading' ? shown : null;
  const shownConnection = connections.find((item) => item.connectionId === shown?.connectionId);
  const effort = useThinkingLevels(leading, shownConnection);
  // Windows load with the levels; they gate `/context` and fill its drill list.
  const contexts = useModelContexts(leading, shownConnection);
  useCatalogRefresh(trigger?.drill?.command === 'model');
  // Plugin commands list (and drill) only after a leading `/`, like the quick commands.
  const plugin = usePluginSlash({
    trigger: trigger?.placement === 'leading' ? trigger : null,
    editor,
    actions,
  });
  if (!trigger) return { query: '', groups: [], empty: null };
  if (trigger.drill?.command === 'compact')
    return compactDrill({ query: trigger.drill.query, block: compact, actions, editor, t });
  if (plugin.drill) return plugin.drill;
  const drill = trigger.drill && isDrillCommand(trigger.drill.command) ? trigger.drill : null;

  if (drill?.command === 'context')
    return contextDrill({
      query: drill.query,
      shown,
      connection: shownConnection,
      contexts,
      draftChoice: policy.contextChoice,
      onSelectContextChoice: (contextChoice) =>
        onPolicyChange(withPolicyContext(policy, contextChoice)),
      editor,
      t,
      tp,
    });

  if (drill?.command === 'model') {
    const connectionGroups = connections.map((connection): QuickGroup => {
      const ranked = rankModels(sortModels(connection.catalog), drill.query, connection.name);
      return {
        id: `model:${connection.connectionId}`,
        heading: connection.name,
        // Every model matches the connection name alike, so the heading shows that match once.
        headingRanges: ranked[0]?.match?.ranges.connection,
        icon: <ProviderBrand provider={connection.provider} />,
        notice: connection.catalogError || undefined,
        options: ranked.map(({ item: entry, match }): QuickOption => ({
          value: `model:${JSON.stringify([connection.connectionId, entry.id])}`,
          score: match?.score,
          ranges: match ? { title: match.ranges.name, description: match.ranges.id } : undefined,
          icon: <ProviderBrand provider={connection.provider} />,
          title: entry.name,
          description: entry.name === entry.id ? undefined : entry.id,
          status: connection.connected ? undefined : t('quickPanel.states.providerOffline'),
          disabled: !connection.connected,
          checked: shown?.connectionId === connection.connectionId && shown.modelId === entry.id,
          select: () => {
            if (shown?.connectionId !== connection.connectionId || shown?.modelId !== entry.id) {
              const next = { connectionId: connection.connectionId, modelId: entry.id };
              onPolicyChange({ ...policy, model: next });
            }
            editor.clearTrigger();
          },
        })),
      };
    });
    const aliasGroup = aliasState
      ? modelAliasGroup({
          aliases: aliasState.aliases,
          connections,
          query: drill.query,
          activeAlias: aliasState.activeAlias,
          aliasModified: aliasState.aliasModified,
          onSelectAlias: aliasState.onSelectAlias,
          editor,
          t,
          tp,
        })
      : null;
    const groups = aliasGroup ? [aliasGroup, ...connectionGroups] : connectionGroups;
    const anyModel =
      Boolean(aliasState?.aliases.length) ||
      connections.some((connection) => connection.catalog.length > 0);
    return {
      query: drill.query,
      groups: orderGroups(groups, drill.query),
      empty: anyModel ? tp('models.noMatch') : tp('models.none'),
    };
  }

  if (drill?.command === 'effort') {
    // Like the model popover, the model's own default is unknown until its levels load.
    const current =
      policy.thinkingLevel ??
      shownConnection?.defaultThinkingLevel ??
      (effort.loading ? undefined : effort.defaultLevel);
    // Same substitution as the model popover: an unsupported level clamps to the nearest offered one.
    const selected = resolveSelectedThinkingLevel(current, effort.levels);
    // Why no level can be chosen replaces the list as the panel's empty line.
    const reason = !shown
      ? t('quickPanel.blocked.noModel')
      : effort.loading
        ? t('quickPanel.states.loading')
        : effort.levels.length < 2
          ? t('quickPanel.blocked.noEffort')
          : null;
    const levels = reason ? [] : effort.levels;
    // The level id (`high`) also matches, unmarked, whatever the interface language.
    const options = rankByQuery(levels, drill.query, (level) => ({
      title: tp(`thinkingLevels.levels.${level}`),
      level,
    })).map(({ item: level, match }): QuickOption => ({
      value: `effort:${level}`,
      score: match?.score,
      ranges: match?.ranges,
      icon: <Gauge />,
      title: tp(`thinkingLevels.levels.${level}`),
      checked: level === selected,
      select: () => {
        if (level !== selected) onPolicyChange({ ...policy, thinkingLevel: level });
        editor.clearTrigger();
      },
    }));
    const group = { id: 'effort', heading: tp('thinkingLevels.label'), icon: <Gauge />, options };
    return {
      query: drill.query,
      groups: [group],
      empty: reason ?? t('quickPanel.states.noMatches'),
    };
  }

  if (trigger.placement === 'inline') return skillsView(skills, trigger.query, editor, t);
  const skillOptions = skillGroup(skills, trigger.query, editor, t);
  // A list still loading may yet match, so it is not reported as no match.
  const loading = skills.status === 'loading';

  const context: QuickCommandContext = {
    hasModel: shown !== null,
    effortLevels: effort.loading ? null : effort.levels.length,
    contextKnown: contexts.catalogWindow !== null ? true : contexts.loading ? null : false,
    hasPending: pending,
    compact,
  };
  const run = (command: QuickCommand) => {
    if (command.kind === 'drill') {
      editor.replaceTrigger(`/${command.id} `);
      return;
    }
    // Clear first: a view switch unmounts the composer, and the draft must not keep `/new`.
    editor.clearTrigger();
    command.run(actions);
  };
  const rows = QUICK_COMMANDS.map((command) => {
    const blocked = command.blockedBy?.(context) ?? null;
    const title = t(`quickPanel.commands.${command.id}.title`);
    const description = blocked
      ? t(`quickPanel.blocked.${blocked}`)
      : t(`quickPanel.commands.${command.id}.description`);
    return { command, blocked, title, description };
  });
  // The id (the row's `/model` status) and the English keywords match too, unmarked.
  const matched = rankByQuery(rows, trigger.query, (row) => ({
    title: row.title,
    description: row.description,
    id: row.command.id,
    keywords: row.command.keywords.join(' '),
  })).map(({ item: { command, blocked, title, description }, match }): [string, QuickOption] => {
    const Icon = command.icon;
    const option: QuickOption = {
      value: `command:${command.id}`,
      icon: <Icon />,
      title,
      description,
      ranges: match?.ranges,
      status: `/${command.id}`,
      disabled: blocked !== null,
      score: match?.score,
      select: () => run(command),
    };
    return [command.id, option];
  });
  // Matching built-in rows by name, for the slot's arrangement to order (or hide).
  const commands = new Map(matched);
  const commandGroup = {
    id: 'commands',
    heading: t('quickPanel.groups.commands'),
    icon: <SquareSlash />,
    // Plugin commands join them, and the slot's arrangement orders and hides them all.
    options: plugin.rows(trigger.query, commands),
  };
  // A run in progress lists quick commands only: chips wait until the run finishes.
  if (running)
    return {
      query: trigger.query,
      groups: [commandGroup],
      empty: t('quickPanel.states.runningNoMatches'),
    };
  return {
    query: trigger.query,
    groups: orderGroups([commandGroup, skillOptions], trigger.query),
    empty: loading ? t('quickPanel.states.loading') : t('quickPanel.states.noCommandMatches'),
  };
}
