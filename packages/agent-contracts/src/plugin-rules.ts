import { Type, type Static } from 'typebox';

/**
 * Plugin tool policy as the service's approval gate, its run audit and plugin hooks share it
 * (design §5, C15). Plugin rules (and later `tool.before` hooks) decide per tool call: `block`
 * refuses the call, `ask` marks it for one confirmation by the user (a forced ask), and `allow`
 * never approves anything; it only loses to a stricter decision. Plugin content cannot raise
 * privileges, so a forced ask is checked after the task's session grants and before its tier.
 */

/**
 * A plugin's demand that the user confirms one tool call, whatever the tier would allow. The gate
 * (or, for an MCP proxy, the MCP approval) asks once, as for an `askAlways` request, and the
 * answer is never kept as a session grant or server preapproval; an unattended run declines the
 * call instead. A call of a tool that never reaches a confirm is blocked rather than marked (C19).
 */
export const ForcedAskSchema = Type.Object(
  {
    pluginId: Type.String({ minLength: 1, maxLength: 128 }),
    /** The plugin's display name as the run froze it, for the confirm and the audit. */
    pluginName: Type.String({ minLength: 1, maxLength: 256 }),
    /** Why the plugin asks, in the user's language; absent when the plugin gave no reason. */
    reason: Type.Optional(Type.String({ maxLength: 500 })),
  },
  { additionalProperties: false },
);
export type ForcedAsk = Static<typeof ForcedAskSchema>;

/** The `decision` of a run audit line a plugin rule wrote. */
export const PLUGIN_RULE_DECISION = 'plugin-rule';

/** The effects a rule decision is audited for; `allow` decides nothing and is never audited. */
export const PluginRuleAuditEffectSchema = Type.Union([Type.Literal('ask'), Type.Literal('block')]);
export type PluginRuleAuditEffect = Static<typeof PluginRuleAuditEffectSchema>;

/**
 * One run audit line of a plugin rule that asked for or blocked a tool call. The audit writer adds
 * its `ts`. `overridden` names the weaker rules that matched the same call (strictest wins).
 * `enforcedAs: 'block'` marks an `ask` on a tool that never reaches a confirm, which was blocked
 * instead (C19). `timedOut` names the rules among them that applied because their patterns ran out
 * of time (C20).
 */
export const PluginRuleAuditSchema = Type.Object({
  decision: Type.Literal(PLUGIN_RULE_DECISION),
  taskId: Type.String(),
  runId: Type.String(),
  executionId: Type.String(),
  toolCallId: Type.String(),
  /** The call that issued this one (a codemode script), when another tool made it. */
  parentToolCallId: Type.Optional(Type.String()),
  /** The model-visible tool name the rule matched. */
  tool: Type.String(),
  pluginId: Type.String(),
  /** The rule's qualified name, `<plugin>:<rule>`. */
  rule: Type.String(),
  effect: PluginRuleAuditEffectSchema,
  reason: Type.Optional(Type.String()),
  overridden: Type.Optional(Type.Array(Type.String())),
  enforcedAs: Type.Optional(Type.Literal('block')),
  timedOut: Type.Optional(Type.Array(Type.String())),
});
export type PluginRuleAudit = Static<typeof PluginRuleAuditSchema>;
