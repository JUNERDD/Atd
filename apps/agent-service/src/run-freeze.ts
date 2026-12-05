import { errorMessage, type TaskRun } from '@atd/agent-contracts';
import { readAgentHarness } from './atd-agents/harness.js';
import {
  freezeCatalogAgents,
  type CatalogAgentSources,
  type RunCatalogAgents,
} from './atd-agents/run-agents.js';
import { McpAuthority } from './mcp/index.js';
import { freezeRunMcp, releaseRunMcp } from './mcp/staging.js';
import type { MemoryRuntimeStore } from './memory/engine-types.js';
import { logMemoryEvents, MemoryAuthority } from './memory/index.js';
import {
  EMPTY_RUN_MEMORY,
  freezeRunMemory,
  runMemoryChars,
  type RunMemory,
} from './memory/run-memory.js';
import { inSnapshot, mapPluginComponents } from './plugins/components.js';
import { pluginTextLanguage } from './plugins/item-text.js';
import type { PluginAgent } from './plugins/map.js';
import type { FrozenRule } from './plugins/rules.js';
import {
  freezePluginContent,
  NO_PLUGIN_CONTENT,
  type RunPluginContent,
} from './plugins/run-content.js';
import { freezeRunPlugins, releaseRunPlugins } from './plugins/run-snapshot.js';
import type { PluginSkillSet } from './plugins/skill-set.js';
import {
  resolveRunReferences,
  type ReferenceContext,
  type RunReferences,
} from './references/material.js';
import { takeTaskReferences } from './references/staging.js';
import { computerToolFor } from './computer/tool-set.js';
import { recordRunPrepDegradation } from './diagnostics/run-prep-ring.js';
import { ResourceStore } from './resources.js';
import { freezeSkillsForRun } from './run-freeze-skills.js';
import { skillProfilePaths } from './skills/profile.js';
import { skillChars, type RunSkills } from './skills/run-skills.js';
import type { RunSkillCatalog } from './skills/skill-catalog.js';
import { releaseRun } from './skills/versions.js';
import type { RuntimeAgent } from './subagents/agents.js';
import { readServiceId } from './storage.js';
import type { RunnerContext } from './task-runner.js';
import { CONTEXT_BUDGET, runInputSize } from './tasks/run-budget.js';
import { timePreparation } from './run-preparation-timing.js';

/** What a freeze needs from the task runner: its context, task and run audit. */
export interface RunFreezeDeps {
  ctx: RunnerContext;
  taskId: string;
  audit: (entry: Record<string, unknown>) => void;
  runSignal?: () => AbortSignal;
}

/** What a run's freeze resolved for its material and session. */
export interface FrozenSelections {
  references: RunReferences;
  skills: RunSkills;
  /** The skills the run's model is told about and may load (skills/skill-catalog.ts). */
  catalog: RunSkillCatalog;
  /** The memory the run's model is told about (memory/run-memory.ts); empty with memory off. */
  memory: RunMemory;
  /**
   * The runtime agents the run's session registers: every catalog subagent the run registers,
   * referenced or not (atd-agents/run-agents.ts); none when the catalog has none enabled.
   */
  agents: RuntimeAgent[];
  /** Whether the run has the `computer` tool (computer/tool-set.ts `computerToolFor`). */
  computer: boolean;
  /** The run's plugin instructions section (plugins/instructions-section.ts); empty for none. */
  pluginInstructions: string;
  /** The plugin rules applied to the run's tool calls (plugins/rules-policy.ts). */
  pluginRules: FrozenRule[];
  /** The plugin hooks and tools of the run's agent (plugins/hooks/frozen-set.ts). */
  pluginAgent: RunPluginContent['agent'];
}

/**
 * Accept-time freeze of the selections staged for a task's next run. Staging
 * is consumed once here; the frozen role and MCP records are what the run's
 * session binding reads (run-binding.ts), the skills the run loads are
 * captured with their bodies, the catalog subagents are resolved for the
 * binding and the resolved references are returned for the run's material,
 * so later staging or catalog changes never reach this run.
 */
export async function freezeRunSelections(
  deps: RunFreezeDeps,
  run: TaskRun,
): Promise<FrozenSelections> {
  // The plugin catalog freezes first (D4): skills, agents and MCP below all read the run's
  // snapshot, so a plugin or item toggled later never changes what this run may use. Skills, MCP
  // and the agent harness do not read each other, so they freeze together.
  const plugins = await timePreparation('freeze_plugins', () => freezePlugins(deps, run));
  // Decided once here, so the catalog's skills and the session's tools agree (run-binding.ts).
  if (run.snapshot.trigger !== undefined && run.snapshot.computer !== undefined)
    await deps.ctx.computer.ensureEnginesFor(run.snapshot.computer.bindingIds, deps.runSignal?.());
  const computer = computerToolFor(run.snapshot, deps.ctx.computer);
  const [{ toolCeiling, skills, catalog }, mcp, harness] = await Promise.all([
    timePreparation('freeze_skills', () => freezeSkillsForRun(deps, run, plugins.skills, computer)),
    timePreparation('freeze_mcp', () => freezeMcp(deps, run)),
    // Agents turned off in Settings stay off for this run even if they are turned on during it,
    // and a permission change made during the run applies from the next one.
    readAgentHarness(deps.ctx.paths.root),
  ]);
  const { disabled: disabledAgents, permissions: agentPermissions } = harness;
  // Memory, then references, take what the run's input, skills and plugin instructions leave of the
  // budget; references get the instructions' share within `skillChars`, the sections taken first.
  const chars =
    skillChars(run.id, skills.loaded, catalog) + plugins.content.instructions.text.length;
  const room = CONTEXT_BUDGET - runInputSize(run.snapshot) - chars;
  const memory = await freezeMemory(deps, run, (store) =>
    freezeRunMemory(store, run.snapshot.memory, room),
  );
  const catalogAgents = await freezeAgents(deps, run, {
    toolCeiling,
    disabled: disabledAgents,
    permissions: agentPermissions,
    plugins: plugins.agents,
  });
  const references = await freezeReferencesForRun(deps, run, {
    toolCeiling,
    mcp,
    skillChars: chars,
    memoryChars: runMemoryChars(memory),
    agents: catalogAgents,
  });
  const agents = catalogAgents.registered.map(({ agent }) => agent);
  return {
    references,
    skills,
    catalog,
    memory,
    agents,
    computer,
    pluginInstructions: plugins.content.instructions.text,
    pluginRules: plugins.content.rules,
    pluginAgent: plugins.content.agent,
  };
}

/**
 * Freezes the catalog subagents the run registers whether or not its message references them
 * (atd-agents/run-agents.ts). An unreadable `~/.atd/agents` never fails the run: it registers
 * the plugin subagents only, and the log and audit say so.
 */
async function freezeAgents(
  deps: RunFreezeDeps,
  run: TaskRun,
  sources: CatalogAgentSources,
): Promise<RunCatalogAgents> {
  const agents = await freezeCatalogAgents(sources);
  if (agents.catalogError) {
    recordRunPrepDegradation(run.id, 'freeze_agents', 'agent_catalog_degraded');
    deps.ctx.log.warn('The agent catalog is unavailable; the run registers no ~/.atd/agents.', {
      taskId: deps.taskId,
      error: agents.catalogError,
    });
  }
  deps.audit({
    taskId: deps.taskId,
    runId: run.id,
    catalogAgents: agents.registered.map(({ agent }) => agent.name),
    catalogAgentsUnavailable: Object.fromEntries(agents.unavailable),
    ...(agents.catalogError && { catalogError: agents.catalogError }),
  });
  return agents;
}

/**
 * Freezes the memory the run's model is told about with `freeze` (memory/run-memory.ts: the full
 * sections, or a lite run's core only) from the memory store, and audits what it holds. Memory is
 * optional for a run: a store that cannot load never fails it, it runs without memory sections,
 * and the log and audit say so.
 */
export async function freezeMemory(
  deps: RunFreezeDeps,
  run: TaskRun,
  freeze: (store: Pick<MemoryRuntimeStore, 'enabledUnits'>) => Promise<RunMemory>,
): Promise<RunMemory> {
  if (!run.snapshot.memory) return EMPTY_RUN_MEMORY;
  try {
    const { agentDir } = deps.ctx.paths;
    const store = await MemoryAuthority.authorityFor(agentDir, logMemoryEvents(deps.ctx.log));
    const memory = await freeze(store);
    deps.audit({
      taskId: deps.taskId,
      runId: run.id,
      memory: {
        named: memory.names.size,
        coreChars: memory.coreText.length,
        indexChars: memory.indexText.length,
        chars: runMemoryChars(memory),
      },
    });
    return memory;
  } catch (error) {
    recordRunPrepDegradation(run.id, 'freeze_memory', 'memory_degraded');
    deps.ctx.log.warn('Memory is unavailable; the run continues without it.', {
      taskId: deps.taskId,
      error: errorMessage(error),
    });
    deps.audit({ taskId: deps.taskId, runId: run.id, memoryDegraded: true });
    return EMPTY_RUN_MEMORY;
  }
}

/**
 * Releases the run's frozen skill, MCP and plugin records once the run ends; releasing the plugin
 * snapshot lets superseded plugin revisions be collected.
 */
export async function releaseRunSelections(deps: RunFreezeDeps, runId: string): Promise<void> {
  try {
    await releaseRun(skillProfilePaths(deps.ctx.paths.root, deps.ctx.paths.agentDir), runId);
    await releaseRunMcp(deps.ctx.paths.root, runId);
    await releaseRunPlugins(deps.ctx.paths.root, runId);
  } catch (error) {
    deps.ctx.log.warn('Run snapshot release failed.', {
      taskId: deps.taskId,
      error: errorMessage(error),
    });
  }
}

/**
 * Freezes the run's plugin snapshot (plugins/run-snapshot.ts) and answers what skills, agent
 * references, instructions and rules read from it; instructions and rules by content
 * (plugins/run-content.ts). A plugin failure never fails the run: it runs as before plugins, with
 * host skills only and no plugin agents, servers, instructions or rules, and the audit says so.
 */
async function freezePlugins(
  deps: RunFreezeDeps,
  run: TaskRun,
): Promise<{
  skills: PluginSkillSet;
  agents: ReadonlyMap<string, PluginAgent>;
  content: RunPluginContent;
}> {
  try {
    const plugins = await freezeRunPlugins(deps.ctx.paths.root, run.id);
    const components = await mapPluginComponents(plugins.host, plugins.view, new Set(['agent']));
    const agents = new Map<string, PluginAgent>(
      components.agents
        .filter(({ item }) => inSnapshot(plugins.snapshot, item))
        .map(({ value }) => [value.name, value]),
    );
    const language = await pluginTextLanguage(deps.ctx.paths.root, deps.ctx.log);
    const content = freezePluginContent(plugins.view, plugins.snapshot, language);
    if (content.missing.length)
      deps.ctx.log.warn('Plugin content this run froze earlier is gone; the run goes without it.', {
        taskId: deps.taskId,
        items: content.missing,
      });
    deps.audit({
      taskId: deps.taskId,
      runId: run.id,
      plugins: plugins.snapshot.plugins,
      pluginItems: Object.fromEntries(
        Object.entries(plugins.snapshot.items).map(([kind, names]) => [kind, names.length]),
      ),
      ...(content.instructions.truncated.length
        ? { pluginInstructionsCut: content.instructions.truncated }
        : {}),
      ...(content.missing.length ? { pluginContentMissing: content.missing } : {}),
      ...(content.ignoredHooks.length ? { pluginHooksIgnored: content.ignoredHooks } : {}),
    });
    return { skills: plugins.skills, agents, content };
  } catch (error) {
    recordRunPrepDegradation(run.id, 'freeze_plugins', 'plugins_degraded');
    deps.ctx.log.warn('Plugin freeze degraded: plugins are unavailable to this run.', {
      taskId: deps.taskId,
      error: errorMessage(error),
    });
    deps.audit({ taskId: deps.taskId, runId: run.id, pluginsDegraded: true });
    return {
      skills: {
        records: [],
        items: new Map(),
        effective: new Set(),
        sharedEnabled: true,
        hostSkills: null,
      },
      agents: new Map(),
      content: NO_PLUGIN_CONTENT,
    };
  }
}

/**
 * Resolves the references staged for this run against the tool ceiling, MCP
 * state, skills and catalog subagents frozen just before (references/material.ts).
 * They reach the run only through its material, so nothing is written per run
 * and nothing needs a release.
 */
async function freezeReferencesForRun(
  deps: RunFreezeDeps,
  run: TaskRun,
  frozen: Pick<ReferenceContext, 'toolCeiling' | 'mcp' | 'skillChars' | 'memoryChars' | 'agents'>,
): Promise<RunReferences> {
  const references = await takeTaskReferences(deps.ctx.paths.root, deps.taskId);
  const resolved = await resolveRunReferences(
    {
      ledger: deps.ctx.ledger,
      dataDir: deps.ctx.paths.root,
      agentDir: deps.ctx.paths.agentDir,
      log: deps.ctx.log,
      taskId: deps.taskId,
      run,
      ...frozen,
    },
    references,
  );
  for (const entry of resolved.audit) deps.audit({ taskId: deps.taskId, runId: run.id, ...entry });
  return resolved;
}

/** Freezes the run's MCP servers and its staged tool selection, if any. */
async function freezeMcp(
  deps: RunFreezeDeps,
  run: TaskRun,
): Promise<NonNullable<ReferenceContext['mcp']>> {
  // MCP run freeze: captures the authority snapshot revision once at accept.
  // Pi binds proxies from this revision; later config edits bump the live
  // revision and apply next run.
  const { ctx } = deps;
  const serviceId = await readServiceId(ctx.paths);
  const authority = await McpAuthority.authorityFor({
    serviceId,
    dataDir: ctx.paths.root,
    cwd: ctx.paths.root,
    events: ctx.events,
    confirms: ctx.confirms,
    resources: new ResourceStore(ctx.ledger, ctx.paths),
    log: ctx.log,
  });
  const snapshot = authority.snapshot();
  const staged = await freezeRunMcp(ctx.paths.root, deps.taskId, run.id);
  deps.audit({
    taskId: deps.taskId,
    runId: run.id,
    mcpRevision: snapshot.revision,
    mcpServers: snapshot.servers.length,
    mcpStaged: staged ? staged.tools.length : null,
  });
  return {
    servers: await authority.runServers(run.id),
    selected: staged ? staged.tools : null,
  };
}
