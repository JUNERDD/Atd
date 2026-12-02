import {
  ArrowsToAxisDashedHorizontal,
  Astroid,
  BrainCircuit,
  Gauge,
  History,
  Layers,
  ListOrdered,
  Settings,
  type LucideIcon,
} from 'lucide-react';
import { useMemo } from 'react';
import type { ContributionCommandEntry, ContributionEntry } from '@atd/agent-contracts';
import type { CompactBlock } from '../agent/compaction/compact-availability';
import { useContributions } from '../plugins/use-contributions';
import type { CommandIds } from './trigger';

/**
 * Quick commands that open a second-level list instead of running at once.
 * The editor reports `trigger.drill` only for these ids (`/model gpt` → drill `model`).
 */
export const DRILL_COMMAND_IDS = ['model', 'effort', 'context'] as const;

export type DrillCommandId = (typeof DRILL_COMMAND_IDS)[number];

/**
 * Run commands that take free text: `/compact keep the API decisions` reports `trigger.drill`
 * like a drill command, and its query becomes the command's argument instead of a list filter.
 */
export const ARGUMENT_COMMAND_IDS = ['compact'] as const;

/** Composer-owned actions that quick commands run after the trigger text is cleared. */
export interface QuickActions {
  newTask: () => void;
  openHistory: () => void;
  /**
   * Opens the input step of the command `id` (a service command id), as the home launch row
   * does: what a plugin's prompt command in the `/` list runs.
   */
  chooseCommand: (id: string) => void;
}

/** Composer-owned actions beyond `QuickActions`; `showQueue` reopens the approval/queue popover. */
export type QuickCommandActions = QuickActions & {
  openSettings: () => void;
  showQueue: () => void;
  /** Compacts the open task's context, focused by `/compact <instructions>` when given. */
  compact: (instructions?: string) => void;
};

/** What decides whether a command can run for the current draft. */
export interface QuickCommandContext {
  /** A model is selected for this draft or by default. */
  hasModel: boolean;
  /** Effort levels the model offers; `null` while they load. */
  effortLevels: number | null;
  /** Whether the model's context window is known, so it can be chosen; `null` while it loads. */
  contextKnown: boolean | null;
  /** Something waits above the composer: an approval, a question, or a queued message. */
  hasPending: boolean;
  /** Why the open task cannot be compacted now; null when it can. */
  compact: CompactBlock | null;
}

/** Why a command is greyed out; each maps to `quickPanel.blocked.*`. */
export type QuickCommandBlock = 'noModel' | 'noEffort' | 'noContext' | 'noPending' | CompactBlock;

interface CommandBase {
  icon: LucideIcon;
  /** English search terms beyond the id and the localized title. */
  keywords: readonly string[];
  blockedBy?: (context: QuickCommandContext) => QuickCommandBlock | null;
}

/**
 * Renderer-run commands; none is ever sent as text. A drill command replaces the trigger with
 * `/<id> ` so the editor reports its drill list; the others clear the trigger text, then run.
 * Titles and descriptions live at `quickPanel.commands.<id>.*`.
 */
export type QuickCommand =
  | (CommandBase & { kind: 'drill'; id: DrillCommandId })
  | (CommandBase & {
      kind: 'run';
      id: 'new' | 'history' | 'queue' | 'settings' | 'compact';
      run: (actions: QuickCommandActions) => void;
    });

export const QUICK_COMMANDS: readonly QuickCommand[] = [
  {
    kind: 'run',
    id: 'new',
    icon: Astroid,
    keywords: ['chat', 'conversation', 'clear'],
    run: (actions) => actions.newTask(),
  },
  { kind: 'drill', id: 'model', icon: BrainCircuit, keywords: ['provider', 'llm'] },
  {
    kind: 'drill',
    id: 'effort',
    icon: Gauge,
    keywords: ['thinking', 'reasoning'],
    blockedBy: ({ hasModel, effortLevels }) =>
      !hasModel ? 'noModel' : effortLevels !== null && effortLevels < 2 ? 'noEffort' : null,
  },
  {
    kind: 'drill',
    id: 'context',
    icon: Layers,
    keywords: ['window', 'tokens', 'long'],
    blockedBy: ({ hasModel, contextKnown }) =>
      !hasModel ? 'noModel' : contextKnown === false ? 'noContext' : null,
  },
  {
    kind: 'run',
    id: 'compact',
    icon: ArrowsToAxisDashedHorizontal,
    keywords: ['summarize', 'summary', 'context', 'tokens'],
    blockedBy: ({ compact }) => compact,
    run: (actions) => actions.compact(),
  },
  {
    kind: 'run',
    id: 'history',
    icon: History,
    keywords: ['tasks', 'conversations'],
    run: (actions) => actions.openHistory(),
  },
  {
    kind: 'run',
    id: 'queue',
    icon: ListOrdered,
    keywords: ['pending', 'waiting', 'approval', 'queued', 'messages'],
    blockedBy: ({ hasPending }) => (hasPending ? null : 'noPending'),
    run: (actions) => actions.showQueue(),
  },
  {
    kind: 'run',
    id: 'settings',
    icon: Settings,
    keywords: ['preferences', 'options'],
    run: (actions) => actions.openSettings(),
  },
];

/**
 * A plugin command placed in the `/` list (`slash`, `GET /v1/ui/contributions`). `id` is the
 * token typed after `/`: the command's item name in lower case (the editor matches typed ids in
 * lower case), or its whole entry id `<plugin>:<item>` when that name is a built-in command's or
 * another listed plugin command's, so no token is ever ambiguous.
 */
export interface PluginQuickCommand {
  id: string;
  entry: ContributionCommandEntry;
}

const BUILTIN_IDS: ReadonlySet<string> = new Set(QUICK_COMMANDS.map((command) => command.id));

/** The plugin command entries among the `/` list's `entries`, in their order, with their tokens. */
export function pluginQuickCommands(entries: readonly ContributionEntry[]): PluginQuickCommand[] {
  const commands = entries.filter((entry) => entry.kind === 'command');
  const names = commands.map((entry) => entry.id.slice(entry.pluginId.length + 1).toLowerCase());
  return commands.map((entry, index) => {
    const name = names[index] ?? entry.id;
    const shared = BUILTIN_IDS.has(name) || names.indexOf(name) !== names.lastIndexOf(name);
    return { id: shared ? entry.id.toLowerCase() : name, entry };
  });
}

/**
 * The ids the composer editor recognizes after a leading `/` (it never imports the table above):
 * the built-in commands and `plugin`'s tokens. `/<id> <query>` drills into the built-in drill and
 * argument commands and into a plugin command that opens a view.
 */
export function quickCommandIds(plugin: readonly PluginQuickCommand[]): CommandIds {
  return {
    all: [...BUILTIN_IDS, ...plugin.map((command) => command.id)],
    drillable: [
      ...DRILL_COMMAND_IDS,
      ...ARGUMENT_COMMAND_IDS,
      ...plugin.filter((command) => command.entry.handler === 'view').map(({ id }) => id),
    ],
  };
}

/** The editor's `/` ids for this window, following the plugin commands placed in the `/` list. */
export function useQuickCommandIds(): CommandIds {
  const slash = useContributions().entries('slash');
  return useMemo(() => quickCommandIds(pluginQuickCommands(slash)), [slash]);
}

/** Narrows the editor's reported drill command to a known drill list. */
export function isDrillCommand(command: string): command is DrillCommandId {
  const ids: readonly string[] = DRILL_COMMAND_IDS;
  return ids.includes(command);
}
