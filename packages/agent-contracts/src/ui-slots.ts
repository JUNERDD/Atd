import { Type, type Static } from 'typebox';
import { ITEM_NAME_PATTERN, PLUGIN_NAME_PATTERN } from '@atd/plugin-kit/model';
import { Identifier } from './identifiers.js';

/**
 * UI slots (plugin-system plan T5, design §6): the closed `SlotId` union and what each slot
 * accepts, which built-ins it shows and can hide, and whether it can be replaced.
 *
 * Entries are named the same way everywhere: a built-in is `builtin.<name>`, a plugin command is
 * `<plugin>:<item>`. A layout key names an entry in one slot, `<slot>:<entry>`
 * (`slash:builtin.model`, `itemMenu:session:focus-mode:pin-note`); it is what the `layout` setting
 * and a plugin's `layout.hide` list.
 */

/** Things an item menu can be opened on; each is the slot `itemMenu:<entity>`. */
export const ITEM_MENU_ENTITIES = ['session'] as const;
export type ItemMenuEntity = (typeof ITEM_MENU_ENTITIES)[number];

/**
 * What an item menu entry acts on: the session (task) whose menu ran it. The host hands it to a
 * command run and to a view's `load` event.
 */
export const SlotSubjectSchema = Type.Object(
  { entity: Type.Literal('session'), id: Identifier },
  { additionalProperties: false },
);
export type SlotSubject = Static<typeof SlotSubjectSchema>;

/**
 * Slots the host renders plugin commands in itself and `GET /v1/ui/contributions` serves, in the
 * order the Interface layout page lists them.
 */
export const CONTRIBUTION_SLOTS = [
  'slash',
  'turnActions',
  'panelHeader',
  'itemMenu:session',
  'composerAttach',
  'turnSelection',
  'userMessage',
  'mention',
] as const;
export type ContributionSlotId = (typeof CONTRIBUTION_SLOTS)[number];
/** Kept literal so the static type stays a union; update it together with `CONTRIBUTION_SLOTS`. */
export const ContributionSlotIdSchema = Type.Union([
  Type.Literal('slash'),
  Type.Literal('turnActions'),
  Type.Literal('panelHeader'),
  Type.Literal('itemMenu:session'),
  Type.Literal('composerAttach'),
  Type.Literal('turnSelection'),
  Type.Literal('userMessage'),
  Type.Literal('mention'),
]);

/**
 * Every slot. Beyond the contribution slots: native and list slots fed from the command list
 * (`launchRow`, `selectionToolbar`, `miniPanel`) or `/v1/status-items` (`statusItems`), and the
 * replaceable slots plugin surfaces and themes fill (`homeEmpty`, `theme`, `toolResult:<tool>`).
 */
export const FIXED_SLOT_IDS = [
  ...CONTRIBUTION_SLOTS,
  'launchRow',
  'selectionToolbar',
  'miniPanel',
  'statusItems',
  'homeEmpty',
  'theme',
] as const;
/** A tool's result view, which only the tool's own plugin may replace. */
export type ToolResultSlotId = `toolResult:${string}`;
export type SlotId = (typeof FIXED_SLOT_IDS)[number] | ToolResultSlotId;

/** What a slot takes from plugins. */
export type SlotAccepts =
  /** Commands of any handler. */
  | 'command'
  /** Only commands that open a view, whose items the slot groups (`mention`). */
  | 'viewCommand'
  | 'statusItem'
  /** A host view or a plugin surface that draws the slot's content. */
  | 'renderer'
  | 'theme';

/**
 * Whether a plugin can replace the slot's own content: never, only for its own tools' results
 * (`ownTools`), once the user picks it in Settings (`userChoice`), or as the one chosen (`single`).
 */
export type SlotReplaceable = false | 'ownTools' | 'userChoice' | 'single';

/** Where a slot's entries come from. */
export type SlotSource = 'contributions' | 'commands' | 'statusItems' | 'themes' | 'surfaces';

/** A built-in entry. One that is not hideable is fixed: always shown, at its default position. */
export interface SlotBuiltin {
  readonly name: string;
  readonly hideable: boolean;
}

export interface SlotDescriptor {
  readonly accepts: readonly SlotAccepts[];
  /** The slot's own entries, in their default order. */
  readonly builtins: readonly SlotBuiltin[];
  /** How many built-ins come before plugin entries in the default order. */
  readonly pluginIndex: number;
  readonly replaceable: SlotReplaceable;
  readonly source: SlotSource;
  /** Whether Settings › General › Interface layout lists the slot (T8 design). */
  readonly layoutPage: boolean;
}

const hideable = (...names: string[]) => names.map((name) => ({ name, hideable: true }));
const fixed = (...names: string[]) => names.map((name) => ({ name, hideable: false }));

const listSlot = (source: SlotSource, accepts: SlotAccepts): SlotDescriptor => ({
  accepts: [accepts],
  builtins: [],
  pluginIndex: 0,
  replaceable: false,
  source,
  layoutPage: false,
});

/**
 * The slot registry. Built-in names are the ids the host components already use (quick commands,
 * the turn's More menu, the panel header, the session menu, the composer's attach menu).
 */
export const SLOTS: Readonly<Record<(typeof FIXED_SLOT_IDS)[number], SlotDescriptor>> = {
  slash: {
    accepts: ['command'],
    builtins: [
      ...fixed('new'),
      ...hideable('model', 'effort', 'context', 'compact', 'history', 'queue'),
      ...fixed('settings'),
    ],
    pluginIndex: 1,
    replaceable: false,
    source: 'contributions',
    layoutPage: true,
  },
  turnActions: {
    accepts: ['command'],
    builtins: hideable('copyMarkdown', 'saveMarkdown', 'share', 'remember'),
    pluginIndex: 4,
    replaceable: false,
    source: 'contributions',
    layoutPage: true,
  },
  panelHeader: {
    accepts: ['command'],
    builtins: [...hideable('find', 'apps', 'history'), ...fixed('settings')],
    pluginIndex: 0,
    replaceable: false,
    source: 'contributions',
    layoutPage: true,
  },
  'itemMenu:session': {
    accepts: ['command'],
    builtins: [...hideable('pin', 'rename', 'copyId'), ...fixed('delete')],
    pluginIndex: 3,
    replaceable: false,
    source: 'contributions',
    layoutPage: true,
  },
  composerAttach: {
    accepts: ['command'],
    builtins: fixed('screenshot', 'upload', 'folder', 'mention'),
    pluginIndex: 4,
    replaceable: false,
    source: 'contributions',
    layoutPage: false,
  },
  turnSelection: {
    accepts: ['command'],
    builtins: fixed('quote', 'copy'),
    pluginIndex: 2,
    replaceable: false,
    source: 'contributions',
    layoutPage: false,
  },
  userMessage: {
    accepts: ['command'],
    builtins: fixed('copy', 'edit'),
    pluginIndex: 2,
    replaceable: false,
    source: 'contributions',
    layoutPage: false,
  },
  mention: listSlot('contributions', 'viewCommand'),
  launchRow: listSlot('commands', 'command'),
  selectionToolbar: listSlot('commands', 'command'),
  miniPanel: listSlot('commands', 'command'),
  statusItems: listSlot('statusItems', 'statusItem'),
  homeEmpty: { ...listSlot('surfaces', 'renderer'), replaceable: 'userChoice' },
  theme: { ...listSlot('themes', 'theme'), replaceable: 'single' },
};

const isToolResultSlot = (slot: SlotId): slot is ToolResultSlotId => slot.startsWith('toolResult:');

/** The descriptor of any slot, `toolResult:<tool>` included. */
export function slotDescriptor(slot: SlotId): SlotDescriptor {
  if (isToolResultSlot(slot))
    return { ...listSlot('surfaces', 'renderer'), replaceable: 'ownTools' };
  return SLOTS[slot];
}

/** Whether `slot` is a slot `GET /v1/ui/contributions` serves. */
export function isContributionSlot(slot: string): slot is ContributionSlotId {
  return (CONTRIBUTION_SLOTS as readonly string[]).includes(slot);
}

/** Drops a name pattern's anchors so two can be joined. */
const unanchored = (pattern: string) => pattern.slice(1, -1);

const BUILTIN_ENTRY = 'builtin\\.[a-z][A-Za-z0-9]*';
const PLUGIN_ENTRY = `${unanchored(PLUGIN_NAME_PATTERN)}:${unanchored(ITEM_NAME_PATTERN)}`;
const SLOT_ALTERNATIVES = CONTRIBUTION_SLOTS.join('|');

/** An entry: `builtin.<name>` or a plugin command `<plugin>:<item>`. */
export const SlotEntryIdSchema = Type.String({
  minLength: 3,
  maxLength: 256,
  pattern: `^(?:${BUILTIN_ENTRY}|${PLUGIN_ENTRY})$`,
});
export type SlotEntryId = Static<typeof SlotEntryIdSchema>;

/** An entry in one contribution slot, `<slot>:<entry>`. */
export const LayoutKeySchema = Type.String({
  minLength: 5,
  maxLength: 320,
  pattern: `^(?:${SLOT_ALTERNATIVES}):(?:${BUILTIN_ENTRY}|${PLUGIN_ENTRY})$`,
});
export type LayoutKey = Static<typeof LayoutKeySchema>;

export const builtinEntryId = (name: string): SlotEntryId => `builtin.${name}`;
export const pluginEntryId = (pluginId: string, item: string): SlotEntryId => `${pluginId}:${item}`;
export const layoutKey = (slot: ContributionSlotId, entry: SlotEntryId): LayoutKey =>
  `${slot}:${entry}`;

/** Splits a layout key at its slot; the longest slot prefix wins (`itemMenu:session`). */
export function parseLayoutKey(
  key: string,
): { slot: ContributionSlotId; entry: SlotEntryId } | undefined {
  let found: ContributionSlotId | undefined;
  for (const slot of CONTRIBUTION_SLOTS) {
    if (key.startsWith(`${slot}:`) && (found === undefined || slot.length > found.length)) {
      found = slot;
    }
  }
  return found === undefined ? undefined : { slot: found, entry: key.slice(found.length + 1) };
}

/** Whether an entry id names a built-in rather than a plugin command. */
export const isBuiltinEntry = (entry: string): boolean => entry.startsWith('builtin.');

/**
 * The `layout` setting (Settings › General › Interface layout), over contribution slots.
 * `hidden` holds the user's own choices by layout key: `true` hides the entry, `false` shows it
 * even where an enabled plugin's layout hides it, and a key not listed follows the plugins. `order`
 * holds, per slot, the movable entries the user put first, in order; it replaces any plugin's order
 * for that slot, and entries it leaves out follow in their default order. With `pluginDefaults`
 * off, no plugin's layout applies. Fixed built-ins ignore all of it.
 */
export const LayoutSettingSchema = Type.Object(
  {
    hidden: Type.Record(LayoutKeySchema, Type.Boolean(), { maxProperties: 1024 }),
    order: Type.Record(
      Type.String({ pattern: `^(?:${SLOT_ALTERNATIVES})$` }),
      Type.Array(SlotEntryIdSchema, { maxItems: 256 }),
      { maxProperties: CONTRIBUTION_SLOTS.length },
    ),
    pluginDefaults: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type LayoutSetting = Static<typeof LayoutSettingSchema>;

export const DEFAULT_LAYOUT_SETTING: LayoutSetting = {
  hidden: {},
  order: {},
  pluginDefaults: true,
};

/**
 * "Restore plugin defaults" for one slot, or for every slot when none is named (which also turns
 * plugin defaults back on): drops the user's order and their choices about plugin entries, and
 * their overrides of a plugin's hiding a built-in. Built-ins the user hid stay hidden.
 */
export function restorePluginDefaults(
  layout: LayoutSetting,
  slot?: ContributionSlotId,
): LayoutSetting {
  const inScope = (candidate: string) => slot === undefined || candidate === slot;
  const hidden = Object.fromEntries(
    Object.entries(layout.hidden).filter(([key, value]) => {
      const parsed = parseLayoutKey(key);
      if (parsed === undefined || !inScope(parsed.slot)) return true;
      return isBuiltinEntry(parsed.entry) && value;
    }),
  );
  const order = Object.fromEntries(
    Object.entries(layout.order).filter(([candidate]) => !inScope(candidate)),
  );
  return { hidden, order, pluginDefaults: slot === undefined ? true : layout.pluginDefaults };
}
