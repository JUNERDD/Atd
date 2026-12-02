import type { ToolResultMessage } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { Compile } from 'typebox/compile';
import {
  GrantScopeSchema,
  PermissionOutcomeSchema,
  PLUGIN_EFFECT_ENTRY,
  PluginEffectRecordSchema,
  SUBAGENT_CHILD_ENTRY,
  SubagentChildEntrySchema,
  type GrantScope,
  type PermissionOutcome,
  type PluginEffectRecord,
  type ProductArtifact,
  type SubagentAgentEntry,
  type SubagentChildEntry,
  type ToolPluginEffect,
} from '@atd/agent-contracts';
import { artifactEntryOf } from './catalog-artifacts.js';
import { withCurrentScope } from './computer/retired.js';
import { readGenerationRecord, readThinkingRecord } from './generation.js';
import { agentEntryOf } from './transcript-details/subagent-define.js';
import type { ServiceBranchItem } from './transcript.js';

/**
 * The app records a session branch keeps beside its messages (tool results, permission outcomes,
 * answers, subagent and plugin entries), collected once per projection so the blocks of
 * transcript-blocks.ts can join them by call id.
 */

const PermissionRecordSchema = Type.Object(
  {
    toolCallId: Type.String(),
    runId: Type.String(),
    scope: GrantScopeSchema,
    outcome: PermissionOutcomeSchema,
    at: Type.Number(),
  },
  { additionalProperties: false },
);

const QuestionRecordSchema = Type.Object(
  {
    toolCallId: Type.String(),
    runId: Type.String(),
    answer: Type.Union([Type.String(), Type.Null()]),
    at: Type.Number(),
  },
  { additionalProperties: false },
);

// Compiled once: every live reprojection checks each record on the branch.
const PermissionRecordValidator = Compile(PermissionRecordSchema);
const QuestionRecordValidator = Compile(QuestionRecordSchema);
const SubagentChildEntryValidator = Compile(SubagentChildEntrySchema);
const PluginEffectValidator = Compile(PluginEffectRecordSchema);

export interface PermissionLookup {
  scope: GrantScope;
  outcome: PermissionOutcome;
}

/** Recorded permission outcomes (`app-permission`) by tool call id. */
export type PermissionLookups = Map<string, PermissionLookup>;

export interface BlockLookups {
  results: Map<string, ToolResultMessage>;
  resultEnds: Map<string, number>;
  permissions: PermissionLookups;
  questions: Map<string, string | null>;
  /** `app-child` entries by the launching `subagent` call id, in `seq` order. */
  children: Map<string, SubagentChildEntry[]>;
  /** `app-agent` entries by the defining `subagent` call id, in entry order. */
  agents: Map<string, SubagentAgentEntry[]>;
  /** Measured generation time (`app-generation` entries) by assistant message `timestamp`. */
  generations: Map<number, number>;
  /** Measured reasoning time (`app-thinking` entries) by thinking block id. */
  thoughts: Map<string, number>;
  /** Personal skills and subagents saved by write and edit (`app-artifact` entries) by call id. */
  artifacts: Map<string, ProductArtifact>;
  /** Plugin effects on calls (`app-plugin-effect` entries with a call id), in entry order (C30). */
  pluginEffects: Map<string, ToolPluginEffect[]>;
}

/** The permission outcomes a session branch recorded; older records read as current ones. */
export function collectPermissionLookups(branch: readonly ServiceBranchItem[]): PermissionLookups {
  const permissions: PermissionLookups = new Map();
  for (const item of branch) {
    if (item.type !== 'custom' || item.customType !== 'app-permission') continue;
    const record = withCurrentScope(item.data);
    if (PermissionRecordValidator.Check(record))
      permissions.set(record.toolCallId, { scope: record.scope, outcome: record.outcome });
  }
  return permissions;
}

/** A valid `app-plugin-effect` record, or null for another entry or a malformed one. */
export function pluginEffectOf(customType: string, data: unknown): PluginEffectRecord | null {
  if (customType !== PLUGIN_EFFECT_ENTRY || !PluginEffectValidator.Check(data)) return null;
  return data;
}

/** The effect as a block lists it: without its call id and time. */
export function toolPluginEffect(record: PluginEffectRecord): ToolPluginEffect {
  const { effect, pluginId, pluginName, reason } = record;
  return { effect, pluginId, pluginName, ...(reason === undefined ? {} : { reason }) };
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  map.set(key, [...(map.get(key) ?? []), value]);
}

/**
 * Collects tool results and app records so blocks can join them by call id. `permissions` adds
 * outcomes recorded in another session: a child's approvals land in its parent's session.
 */
export function collectBlockLookups(
  branch: readonly ServiceBranchItem[],
  permissions?: ReadonlyMap<string, PermissionLookup>,
): BlockLookups {
  const results = new Map<string, ToolResultMessage>();
  const resultEnds = new Map<string, number>();
  const own = collectPermissionLookups(branch);
  const merged: PermissionLookups = new Map([...(permissions ?? []), ...own]);
  const questions = new Map<string, string | null>();
  const children = new Map<string, SubagentChildEntry[]>();
  const agents = new Map<string, SubagentAgentEntry[]>();
  const generations = new Map<number, number>();
  const thoughts = new Map<string, number>();
  const artifacts = new Map<string, ProductArtifact>();
  const pluginEffects = new Map<string, ToolPluginEffect[]>();
  for (const item of branch) {
    if (item.type === 'custom') {
      if (item.customType === 'app-question' && QuestionRecordValidator.Check(item.data))
        questions.set(item.data.toolCallId, item.data.answer);
      const generation = readGenerationRecord(item.customType, item.data);
      if (generation) generations.set(generation.timestamp, generation.durationMs);
      const thought = readThinkingRecord(item.customType, item.data);
      if (thought) thoughts.set(thought.blockId, thought.durationMs);
      if (item.customType === SUBAGENT_CHILD_ENTRY && SubagentChildEntryValidator.Check(item.data))
        append(children, item.data.toolCallId, item.data);
      const agent = agentEntryOf(item.customType, item.data);
      if (agent) append(agents, agent.toolCallId, agent);
      const saved = artifactEntryOf(item.customType, item.data);
      if (saved) artifacts.set(saved.toolCallId, saved.artifact);
      const effect = pluginEffectOf(item.customType, item.data);
      if (effect?.toolCallId !== undefined)
        append(pluginEffects, effect.toolCallId, toolPluginEffect(effect));
      continue;
    }
    if (item.type !== 'message' || item.message.role !== 'toolResult') continue;
    results.set(item.message.toolCallId, item.message);
    if (item.endedAt !== undefined) resultEnds.set(item.message.toolCallId, item.endedAt);
  }
  for (const entries of children.values()) entries.sort((a, b) => a.seq - b.seq);
  return {
    results,
    resultEnds,
    permissions: merged,
    questions,
    children,
    agents,
    generations,
    thoughts,
    artifacts,
    pluginEffects,
  };
}
