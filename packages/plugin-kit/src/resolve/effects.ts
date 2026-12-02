import type { RuleEffect } from '../model/atd-components.js';
import type { PluginComponent } from '../model/kinds.js';
import type {
  EffectConflict,
  InstalledPlugin,
  ResolvedItem,
  ResolvedPlugin,
} from '../model/records.js';
import { canonicalJson } from './canonical.js';

/**
 * Effect collisions (T1.6): contributions that do not share a name but would do the same thing.
 * Each is resolved deterministically in catalog order (host plugins, then installed plugins by
 * id), reported as an `EffectConflict` and as an `effect-collision` warning on the plugin that
 * yields. The item itself stays effective; only the colliding effect is not applied. Themes never
 * collide: many may be installed and the user's appearance setting picks one.
 */

/** How the host compares shortcuts; the kit has no shortcut grammar of its own. */
export interface ShortcutPolicy {
  /** Effective keys the host and the user already hold (as `keyOf` answers them). */
  reserved: readonly string[];
  /**
   * The keys `shortcut` presses on this platform, equal for colliding shortcuts (the host's
   * `effectiveAccelerator`), or null when the host cannot register it at all.
   */
  keyOf(shortcut: string): string | null;
}

/** One plugin's effective items with their components, as the collision checks read them. */
export interface EffectEntry {
  plugin: ResolvedPlugin;
  items: readonly ResolvedItem[];
  installed?: InstalledPlugin;
}

const STRICTNESS: Record<RuleEffect, number> = { allow: 0, ask: 1, block: 2 };

/** The strictest of rule effects that apply to one input: block > ask > allow. */
export function strictestRuleEffect(effects: readonly RuleEffect[]): RuleEffect | null {
  return effects.reduce<RuleEffect | null>(
    (strictest, effect) =>
      strictest === null || STRICTNESS[effect] > STRICTNESS[strictest] ? effect : strictest,
    null,
  );
}

/** Effective items of installed plugins, paired with their components. */
function effectiveComponents(
  entry: EffectEntry,
): { item: ResolvedItem; component: PluginComponent }[] {
  const components = entry.installed?.plugin.components ?? [];
  return entry.items.flatMap((item, index) => {
    const component = components[index];
    return item.enabled && component !== undefined ? [{ item, component }] : [];
  });
}

function shortcutOf(component: PluginComponent): string | undefined {
  if (component.kind === 'command') return component.suggestedShortcut;
  if (component.kind === 'trigger' && component.on.kind === 'hotkey') return component.on.shortcut;
  return undefined;
}

function owner(winner: string): string {
  return winner === 'host' ? 'Atd or your own shortcuts' : `plugin "${winner}"`;
}

function conflict(
  target: ResolvedPlugin,
  record: EffectConflict,
  message: string,
  component?: Pick<PluginComponent, 'kind' | 'name'>,
): EffectConflict {
  target.diagnostics.push({
    level: 'warning',
    code: 'effect-collision',
    message,
    ...(component === undefined
      ? {}
      : { component: { kind: component.kind, name: component.name } }),
  });
  return record;
}

function shortcutConflicts(
  entries: readonly EffectEntry[],
  policy: ShortcutPolicy,
): EffectConflict[] {
  const taken = new Map<string, string>(policy.reserved.map((key) => [key, 'host']));
  const conflicts: EffectConflict[] = [];
  for (const entry of entries) {
    for (const { item, component } of effectiveComponents(entry)) {
      const shortcut = shortcutOf(component);
      if (shortcut === undefined) continue;
      const key = policy.keyOf(shortcut);
      const winner = key === null ? 'host' : taken.get(key);
      if (winner === undefined && key !== null) {
        taken.set(key, entry.plugin.id);
        continue;
      }
      const record = {
        effect: 'shortcut',
        pluginId: entry.plugin.id,
        item: item.name,
        subject: key ?? shortcut,
        winner: winner ?? 'host',
      } as const;
      const reason =
        key === null
          ? 'is not a shortcut this Mac can register'
          : `is already used by ${owner(record.winner)}`;
      conflicts.push(
        conflict(
          entry.plugin,
          record,
          `Shortcut "${shortcut}" of ${component.kind} "${component.name}" ${reason}; it is not registered.`,
          component,
        ),
      );
    }
  }
  return conflicts;
}

/**
 * Layout proposals (D10): the first plugin to order a slot owns its order, and the first plugin to
 * place or hide an entry decides it; a later plugin proposing otherwise yields. The user's own
 * layout is applied by the host on top of the result.
 */
function layoutConflicts(entries: readonly EffectEntry[]): EffectConflict[] {
  const slots = new Map<string, string>();
  const placed = new Map<string, { pluginId: string; hidden: boolean }>();
  const conflicts: EffectConflict[] = [];
  for (const entry of entries) {
    const layout = entry.installed?.plugin.atd?.layout;
    if (layout === undefined || !entry.plugin.enabled) continue;
    const pluginId = entry.plugin.id;
    const yieldTo = (subject: string, winner: string, message: string) => {
      conflicts.push(
        conflict(entry.plugin, { effect: 'layout', pluginId, subject, winner }, message),
      );
    };
    const claim = (subject: string, hidden: boolean) => {
      const existing = placed.get(subject);
      if (existing === undefined) {
        placed.set(subject, { pluginId, hidden });
        return;
      }
      if (existing.hidden === hidden || existing.pluginId === pluginId) return;
      const action = existing.hidden ? 'hides' : 'places';
      yieldTo(
        subject,
        existing.pluginId,
        `Plugin "${existing.pluginId}" already ${action} "${subject}"; this plugin's layout for it is not applied.`,
      );
    };
    for (const [slot, ordered] of Object.entries(layout.order)) {
      const winner = slots.get(slot);
      if (winner !== undefined) {
        yieldTo(
          slot,
          winner,
          `Plugin "${winner}" already arranges "${slot}"; this plugin's order for it is not applied.`,
        );
        continue;
      }
      slots.set(slot, pluginId);
      for (const id of ordered) claim(id, false);
    }
    for (const id of layout.hide) claim(id, true);
  }
  return conflicts;
}

function ruleConflicts(entries: readonly EffectEntry[]): EffectConflict[] {
  const groups = new Map<
    string,
    { entry: EffectEntry; item: ResolvedItem; tool: string; effect: RuleEffect }[]
  >();
  for (const entry of entries) {
    for (const { item, component } of effectiveComponents(entry)) {
      if (component.kind !== 'rule') continue;
      const key = `${component.tool}\u0000${canonicalJson(component.match)}`;
      groups.set(key, [
        ...(groups.get(key) ?? []),
        { entry, item, tool: component.tool, effect: component.effect },
      ]);
    }
  }
  const conflicts: EffectConflict[] = [];
  for (const rules of groups.values()) {
    const strictest = strictestRuleEffect(rules.map((rule) => rule.effect));
    const winner = rules.find((rule) => rule.effect === strictest);
    if (winner === undefined) continue;
    for (const rule of rules) {
      if (rule.effect === strictest) continue;
      const record = {
        effect: 'rule',
        pluginId: rule.entry.plugin.id,
        item: rule.item.name,
        subject: rule.tool,
        winner: winner.entry.plugin.id,
      } as const;
      conflicts.push(
        conflict(
          rule.entry.plugin,
          record,
          `Rule "${rule.item.localName}" (${rule.effect}) is overridden by "${winner.item.name}" (${winner.effect}) for the same "${rule.tool}" input.`,
          { kind: 'rule', name: rule.item.localName },
        ),
      );
    }
  }
  return conflicts;
}

/** Every effect collision of a catalog, in catalog order per effect. */
export function effectConflicts(
  entries: readonly EffectEntry[],
  policy: ShortcutPolicy,
): EffectConflict[] {
  return [
    ...shortcutConflicts(entries, policy),
    ...layoutConflicts(entries),
    ...ruleConflicts(entries),
  ];
}
