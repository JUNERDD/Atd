import type { PluginRuleAuditEffect } from '@atd/agent-contracts';
import { localize, strictestRuleEffect, type RuleEffect } from '@atd/plugin-kit';
import type { KindComponent } from './kind-components.js';
import { testPatterns, type PatternOutcome } from './rules-match.js';
import { noteRuleTimeout } from './rules-timeouts.js';

/**
 * Plugin rules (L1 `rules`, design §5, C15): declarative tool policies a run freezes by content
 * and the service evaluates itself, with no plugin code. A rule names a tool and a pattern per
 * input field; every pattern must match. Across all matching rules the strictest effect decides
 * (block > ask > allow) and the weaker ones are reported beside it. `allow` never approves a call
 * the gate would otherwise ask for or refuse: plugin content cannot raise privileges. Patterns run
 * under a deadline (plugins/rules-match.ts, C20); one that runs out of time fails toward its
 * rule's effect: a `block` or `ask` rule applies, an `allow` rule has none.
 */

/** One input field a rule reads (a dotted key, split) and the pattern its text must match. */
interface FieldPattern {
  path: readonly string[];
  pattern: RegExp;
}

/** One effective rule as a run froze it, its patterns compiled once for every call of the run. */
export interface FrozenRule {
  pluginId: string;
  /** The plugin revision the run froze, which a timeout's diagnostic is reported for. */
  revision: string;
  /** The plugin's display name, for the confirm and the block reason. */
  pluginName: string;
  /** The rule's qualified name, `<plugin>:<rule>`. */
  name: string;
  /** The rule's name within its plugin. */
  localName: string;
  /** The model-visible tool name it applies to (`bash`, `write`, an MCP proxy name). */
  tool: string;
  match: readonly FieldPattern[];
  effect: RuleEffect;
  /** Why the rule exists, in the run's language; absent when the plugin gave no reason. */
  reason?: string;
}

/** What the rules decided for one call; `allow` and no match decide nothing. */
export interface RuleDecision {
  effect: PluginRuleAuditEffect;
  /** The first rule, in catalog order, with the deciding effect. */
  rule: FrozenRule;
  /** Qualified names of the other rules that matched the call with a weaker effect. */
  overridden: string[];
  /** Qualified names of the deciding and overridden rules that applied because time ran out. */
  timedOut: string[];
}

/**
 * Compiles the rules a run froze (plugins/run-content.ts), in catalog order. Patterns compile as
 * the kit validated them, `new RegExp(source)` without flags (C15), and `reason` is localized from
 * the plugin's locale tables for `language`.
 */
export function freezeRules(
  frozen: readonly KindComponent<'rule'>[],
  language: string,
): FrozenRule[] {
  return frozen.map(({ plugin, component, item }) => ({
    pluginId: plugin.id,
    revision: plugin.revision,
    pluginName: plugin.plugin.manifest.displayName ?? plugin.id,
    name: item.name,
    localName: component.name,
    tool: component.tool,
    match: Object.entries(component.match).map(([key, source]) => ({
      path: key.split('.'),
      pattern: new RegExp(source),
    })),
    effect: component.effect,
    ...(component.reason === undefined
      ? {}
      : { reason: localize(plugin.plugin.atd?.locales, component.reason, language) }),
  }));
}

/**
 * The text at `path` in a call's input: each segment an own property of the object (or array)
 * before it. A missing field, or one that is not a string, gives null and matches no pattern.
 */
function fieldText(input: unknown, path: readonly string[]): string | null {
  let value = input;
  for (const segment of path) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, segment)) return null;
    value = Reflect.get(value, segment);
  }
  return typeof value === 'string' ? value : null;
}

/** How the rule's patterns met the call: a field it reads that is absent is a miss. */
function matchOf(rule: FrozenRule, tool: string, input: unknown): PatternOutcome {
  if (rule.tool !== tool) return 'missed';
  const texts: string[] = [];
  for (const { path } of rule.match) {
    const text = fieldText(input, path);
    if (text === null) return 'missed';
    texts.push(text);
  }
  const outcome = testPatterns(
    rule.match.map(({ pattern }) => pattern),
    texts,
  );
  if (outcome === 'timed-out') noteRuleTimeout(rule);
  return outcome;
}

/** Whether the rule takes part in the decision; one that ran out of time fails toward its effect. */
function applies(outcome: PatternOutcome, rule: FrozenRule): boolean {
  return outcome === 'matched' || (outcome === 'timed-out' && rule.effect !== 'allow');
}

/** Decides one tool call against a run's rules; null when nothing asks for or blocks it. */
export function evaluateRules(
  rules: readonly FrozenRule[],
  tool: string,
  input: unknown,
): RuleDecision | null {
  const outcomes = rules.map((rule) => ({ rule, outcome: matchOf(rule, tool, input) }));
  const applied = outcomes.filter(({ rule, outcome }) => applies(outcome, rule));
  const matched = applied.map(({ rule }) => rule);
  // The first rule with the strictest effect: a later rule replaces it only when stricter.
  const rule = matched.reduce<FrozenRule | null>(
    (winner, candidate) =>
      winner === null || strictestRuleEffect([winner.effect, candidate.effect]) !== winner.effect
        ? candidate
        : winner,
    null,
  );
  if (rule === null || rule.effect === 'allow') return null;
  const effect = rule.effect;
  return {
    effect,
    rule,
    overridden: matched.filter((other) => other.effect !== effect).map((other) => other.name),
    timedOut: applied.flatMap(({ rule: timed, outcome }) =>
      outcome === 'timed-out' ? [timed.name] : [],
    ),
  };
}
