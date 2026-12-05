import type { PluginDiagnostic, RuleEffect } from '@atd/plugin-kit';
import { PATTERN_DEADLINE_MS } from './rules-match.js';

/**
 * Rules whose patterns ran past the deadline (plugins/rules-match.ts, C20), reported on the
 * plugin page once per rule and plugin revision until the service restarts. The store lives on
 * `globalThis` because Pi loads a subagent child's tools, and with them this module, again
 * (subagents/registry.ts keeps its records the same way).
 */

/** The rule a timeout is about. */
export interface TimedOutRule {
  pluginId: string;
  revision: string;
  /** The rule's name within its plugin. */
  localName: string;
  effect: RuleEffect;
}

const STORE_KEY = Symbol.for('ai.agent-service.rule-timeouts.v1');
/** Distinct rule revisions kept; the oldest goes first. */
const MAX_REPORTS = 256;

function store(): Map<string, TimedOutRule> {
  const holder = globalThis as { [STORE_KEY]?: Map<string, TimedOutRule> };
  holder[STORE_KEY] ??= new Map();
  return holder[STORE_KEY];
}

/** Records that `rule` ran out of time; once per rule and revision. */
export function noteRuleTimeout(rule: TimedOutRule): void {
  const reports = store();
  const key = `${rule.pluginId}\0${rule.revision}\0${rule.localName}`;
  if (reports.has(key)) return;
  const { pluginId, revision, localName, effect } = rule;
  reports.set(key, { pluginId, revision, localName, effect });
  for (const oldest of reports.keys()) {
    if (reports.size <= MAX_REPORTS) break;
    reports.delete(oldest);
  }
}

/** The plugin page's warnings for the plugin's rules that ran out of time at this revision. */
export function ruleTimeoutDiagnostics(pluginId: string, revision: string): PluginDiagnostic[] {
  return [...store().values()]
    .filter((rule) => rule.pluginId === pluginId && rule.revision === revision)
    .map((rule) => ({
      level: 'warning',
      code: 'invalid-component',
      message: `Rule ${rule.localName} took longer than ${PATTERN_DEADLINE_MS} ms to match a tool call, so ${rule.effect === 'allow' ? 'it was ignored' : 'it was applied as if it matched'}. Simplify its patterns.`,
      component: { kind: 'rule', name: rule.localName },
    }));
}
