import { Type, type Static } from 'typebox';
import {
  AutomationComponentSchema,
  HookComponentSchema,
  InstructionComponentSchema,
  PresetComponentSchema,
  RuleComponentSchema,
  StatusItemComponentSchema,
  SurfaceComponentSchema,
  ThemeComponentSchema,
  ToolComponentSchema,
  TriggerComponentSchema,
  ViewComponentSchema,
} from './atd-components.js';
import {
  AgentComponentSchema,
  CommandComponentSchema,
  McpComponentSchema,
  SkillComponentSchema,
} from './components.js';

/** Every normalized component. Hosts must handle each `kind` explicitly and reject the rest. */
export const PluginComponentSchema = Type.Union([
  SkillComponentSchema,
  AgentComponentSchema,
  CommandComponentSchema,
  McpComponentSchema,
  InstructionComponentSchema,
  RuleComponentSchema,
  ThemeComponentSchema,
  ToolComponentSchema,
  HookComponentSchema,
  ViewComponentSchema,
  SurfaceComponentSchema,
  AutomationComponentSchema,
  PresetComponentSchema,
  TriggerComponentSchema,
  StatusItemComponentSchema,
]);
export type PluginComponent = Static<typeof PluginComponentSchema>;
export type ComponentKind = PluginComponent['kind'];

/** Kinds a host plugin may list. `memory` exists only on host plugins. */
export type PluginItemKind = ComponentKind | 'memory';

/**
 * One value per item kind. Writing every key here (rather than deriving the record) makes adding a
 * kind a type error until it is listed, and keeps the order stable for counts and snapshots.
 */
export function kindRecord<T>(value: (kind: PluginItemKind) => T): Record<PluginItemKind, T> {
  return {
    skill: value('skill'),
    agent: value('agent'),
    command: value('command'),
    mcp: value('mcp'),
    instruction: value('instruction'),
    rule: value('rule'),
    theme: value('theme'),
    tool: value('tool'),
    hook: value('hook'),
    view: value('view'),
    surface: value('surface'),
    automation: value('automation'),
    preset: value('preset'),
    trigger: value('trigger'),
    statusItem: value('statusItem'),
    memory: value('memory'),
  };
}

/** Every item kind, in `kindRecord` order. */
export const PLUGIN_ITEM_KINDS: readonly PluginItemKind[] = Object.freeze(
  Object.values(kindRecord((kind) => kind)),
);

/** Every component kind (item kinds without the host-only `memory`). */
export const COMPONENT_KINDS: readonly ComponentKind[] = Object.freeze(
  PLUGIN_ITEM_KINDS.flatMap((kind) => (kind === 'memory' ? [] : [kind])),
);

export const PluginItemKindSchema = Type.Enum(PLUGIN_ITEM_KINDS);
export const ComponentKindSchema = Type.Enum(COMPONENT_KINDS);

/** Item counts per kind, every kind present. */
export const PluginCountsSchema = Type.Object(
  kindRecord(() => Type.Integer({ minimum: 0 })),
  { additionalProperties: false },
);
export type PluginCounts = Record<PluginItemKind, number>;

/**
 * Kinds a run freezes by content (D14): the snapshot records each item's content hash, so a
 * running task keeps the text and code it started with even if the plugin updates meanwhile.
 */
export type ContentKind = 'instruction' | 'rule' | 'hook' | 'tool';
export const CONTENT_KINDS: readonly ContentKind[] = Object.freeze([
  'instruction',
  'rule',
  'hook',
  'tool',
]);

export function isContentKind(kind: PluginItemKind): kind is ContentKind {
  return kind === 'instruction' || kind === 'rule' || kind === 'hook' || kind === 'tool';
}

/**
 * The kinds every bundle format could hold before the Atd extension: what installing has always
 * allowed. A plugin with no recorded review is treated as reviewed for exactly these (see
 * `BASELINE_REVIEWED_SCOPE`).
 */
export const LEGACY_KINDS: readonly ComponentKind[] = Object.freeze([
  'skill',
  'agent',
  'command',
  'mcp',
]);
