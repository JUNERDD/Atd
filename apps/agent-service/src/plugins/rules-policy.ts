import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { PLUGIN_RULE_DECISION, type ForcedAsk, type PluginRuleAudit } from '@atd/agent-contracts';
import { forceAsk, takeForcedAsk, type ForcedAskCall } from '../harness/forced-ask.js';
import { reachesConfirm } from '../harness/forced-ask-tools.js';
import { effectRecord, sessionEffects, type AppendEffect } from './hooks/effects.js';
import { evaluateRules, type FrozenRule, type RuleDecision } from './rules.js';

/**
 * Applies a run's plugin rules (plugins/rules.ts) to the tool calls of one session, the parent's
 * or a subagent child's, as pi announces each call before it runs (codemode's nested calls
 * included). `block` refuses the call with a reason the model reads. `ask` marks the call for its
 * confirm (harness/forced-ask.ts), which asks the user once, or declines at once in an unattended
 * run; a tool that never reaches a confirm (harness/forced-ask-tools.ts) would run the call
 * unasked, so there the call is blocked instead (C19). Every decision is audited as `plugin-rule`
 * (C15), an ask enforced as a block with `enforcedAs: 'block'`, and shown as a plugin effect on the
 * call (C30) like a hook's.
 */

/** What applying the rules needs of one session. */
export interface RulePolicyHost {
  taskId: string;
  runId: () => string;
  /** The execution its calls run under, as the session's gate reads it. */
  executionId: () => string;
  /** The rules the current run froze (run-freeze.ts). */
  rules: () => readonly FrozenRule[];
  /** This session's tools whose calls reach a confirm (harness/forced-ask-tools.ts). */
  confirming: ReadonlySet<string>;
  audit: (entry: Record<string, unknown>) => void;
}

/** One announced call, as the audit names it. */
interface AnnouncedCall {
  toolCallId: string;
  toolName: string;
  parentToolCallId?: string;
}

/** The forced ask's reason is bounded by its contract (`ForcedAskSchema`). */
const MAX_REASON_CHARS = 500;

export const NO_WORKAROUND =
  'Do not work around it with another tool or another form of the call; tell the user what was blocked.';

function blockReason(rule: FrozenRule): string {
  const why = rule.reason ? `: ${rule.reason}` : '.';
  return `Plugin "${rule.pluginName}" does not allow this call (rule ${rule.name})${why} ${NO_WORKAROUND}`;
}

/** Why an `ask` on a tool that cannot ask the user blocks the call (C19). */
function askBlockReason(rule: FrozenRule, tool: string): string {
  const why = rule.reason ? `: ${rule.reason}` : '.';
  return `Plugin "${rule.pluginName}" requires confirmation for ${tool}, which Atd cannot ask for here (rule ${rule.name})${why} ${NO_WORKAROUND}`;
}

function forcedAsk(rule: FrozenRule): ForcedAsk {
  return {
    pluginId: rule.pluginId,
    pluginName: rule.pluginName,
    ...(rule.reason ? { reason: rule.reason.slice(0, MAX_REASON_CHARS) } : {}),
  };
}

function auditEntry(
  host: RulePolicyHost,
  call: AnnouncedCall,
  decision: RuleDecision,
): PluginRuleAudit {
  return {
    decision: PLUGIN_RULE_DECISION,
    taskId: host.taskId,
    runId: host.runId(),
    executionId: host.executionId(),
    toolCallId: call.toolCallId,
    ...(call.parentToolCallId === undefined ? {} : { parentToolCallId: call.parentToolCallId }),
    tool: call.toolName,
    pluginId: decision.rule.pluginId,
    rule: decision.rule.name,
    effect: decision.effect,
    ...(decision.rule.reason === undefined ? {} : { reason: decision.rule.reason }),
    ...(decision.overridden.length ? { overridden: decision.overridden } : {}),
    ...(decision.timedOut.length ? { timedOut: decision.timedOut } : {}),
  };
}

/** The effect line of a rule's decision, on the call it decided. */
function recordEffect(
  append: AppendEffect,
  call: AnnouncedCall,
  decision: RuleDecision,
  blocked: boolean,
): void {
  const effect = blocked ? 'blocked' : 'asked';
  append(effectRecord(decision.rule, effect, call, decision.rule.reason));
}

/** Registers the rule policy on a session; `pi` is the parent's or a child's extension API. */
export function registerPluginRules(
  pi: Pick<ExtensionAPI, 'on' | 'appendEntry'>,
  host: RulePolicyHost,
): void {
  const append = sessionEffects(pi);
  const callOf = (toolCallId: string): ForcedAskCall => ({
    taskId: host.taskId,
    executionId: host.executionId(),
    toolCallId,
  });
  pi.on('tool_call', (event) => {
    const rules = host.rules();
    if (rules.length === 0) return undefined;
    const decision = evaluateRules(rules, event.toolName, event.input);
    if (decision === null) return undefined;
    const entry = auditEntry(host, event, decision);
    if (decision.effect === 'block') {
      host.audit(entry);
      recordEffect(append, event, decision, true);
      return { block: true, reason: blockReason(decision.rule) };
    }
    if (!reachesConfirm(host.confirming, event.toolName)) {
      host.audit({ ...entry, enforcedAs: 'block' });
      recordEffect(append, event, decision, true);
      return { block: true, reason: askBlockReason(decision.rule, event.toolName) };
    }
    host.audit(entry);
    recordEffect(append, event, decision, false);
    forceAsk(callOf(event.toolCallId), forcedAsk(decision.rule));
    return undefined;
  });
  // A call that failed before reaching its confirm leaves its mark; it is dropped once the call ends.
  pi.on('tool_result', (event) => {
    takeForcedAsk(callOf(event.toolCallId));
    return undefined;
  });
}

/** The rule policy as the parent session's first extension, so it decides before any other. */
export function pluginRulesExtension(host: RulePolicyHost): ExtensionFactory {
  return (pi) => registerPluginRules(pi, host);
}
