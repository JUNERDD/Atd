import { AgentRunInputSchema, APP_CAPABILITY_OPS } from './app-capability-ops.js';
import { CAPABILITY_PLUGIN_CONSUMER_KINDS, type CapabilityModuleId } from './capabilities.js';
import {
  capabilityLimits,
  capabilityModule,
  capabilityOps,
  streamingCapabilityLimits,
} from './capabilities-descriptors.js';
import {
  AgentMessageInputSchema,
  AgentTaskContinueInputSchema,
  AgentTaskRefSchema,
  CapabilityEmptySchema,
  NetFetchInputSchema,
  NetFetchOutputSchema,
  NotificationShowInputSchema,
  ResourceReadInputSchema,
  ResourceReadOutputSchema,
  ResourceWriteInputSchema,
  StatusSetInputSchema,
  UiOpenInputSchema,
} from './capabilities-ops.js';
import { CAPABILITY_SHELL_MODULES } from './capabilities-shell-modules.js';
import { ResourceRefSchema } from './resources.js';

/**
 * The capability registry seed: every module of design §3 with its ops, tiers and limits; the
 * shell-hosted ones live in `capabilities-shell-modules.ts`. The ops apps already call keep their
 * shapes in `APP_CAPABILITY_OPS` (`app-capability-ops.ts`), their one owner: each descriptor here
 * spreads that entry and adds what the registry decides (tier, effect, limits, consumers, marks).
 * An op marked `unavailable` is declared but not offered by this build; it becomes available when
 * its implementing change removes the mark and registers a host. `computer` declares no ops:
 * computer use stays on the task's own path (grants bound to the definition hash), and the module
 * exists so the registry can refuse it to every other consumer.
 *
 * Time limits are backstops against a host that never answers, not budgets: each sits above the
 * longest legitimate call of its op. Sizes default to the transport bound (C8): an op whose answer
 * could exceed it caps its answer there or fails with `payload_too_large`.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const PLUGINS = CAPABILITY_PLUGIN_CONSUMER_KINDS;
const app = APP_CAPABILITY_OPS;

export const CAPABILITY_MODULES = {
  ai: capabilityModule({
    id: 'ai',
    host: 'service',
    consumers: PLUGINS,
    events: {},
    // Answers are bounded by `maxTokens`; the largest ones from slow or reasoning models take
    // several minutes, so 20 minutes only ends a provider that stopped answering.
    ops: capabilityOps('ai', {
      'ai.generate': {
        ...app['ai.generate'],
        tier: 'grant',
        effect: 'act',
        limits: capabilityLimits(20 * MINUTE),
      },
      'ai.stream': {
        ...app['ai.stream'],
        tier: 'grant',
        effect: 'act',
        limits: streamingCapabilityLimits(20 * MINUTE),
      },
    }),
  }),
  agent: capabilityModule({
    id: 'agent',
    host: 'service',
    consumers: PLUGINS,
    events: {},
    ops: capabilityOps('agent', {
      // A background run may wait on its own confirms (each expires after 30 minutes) and run
      // long tools; two hours still ends a run its caller no longer waits for. Apps keep their
      // own path; a plugin's tasks name the plugin as their origin (`TaskOrigin` `plugin`).
      'agent.run': {
        ...app['agent.run'],
        tier: 'grant',
        effect: 'act',
        limits: streamingCapabilityLimits(2 * HOUR),
      },
      'agent.tasks.create': {
        input: AgentRunInputSchema,
        output: AgentTaskRefSchema,
        tier: 'grant',
        effect: 'act',
        limits: capabilityLimits(MINUTE),
      },
      'agent.tasks.continue': {
        input: AgentTaskContinueInputSchema,
        output: AgentTaskRefSchema,
        tier: 'grant',
        effect: 'act',
        limits: capabilityLimits(MINUTE),
      },
      // A surface's message is the user's own words, sent on a gesture in the frame (C36).
      'agent.message': {
        input: AgentMessageInputSchema,
        output: AgentTaskRefSchema,
        tier: 'gesture',
        effect: 'act',
        consumers: ['plugin-surface'],
        limits: capabilityLimits(MINUTE),
      },
    }),
  }),
  // The service's memory store answers from disk; a minute is ample.
  memory: capabilityModule({
    id: 'memory',
    host: 'service',
    consumers: PLUGINS,
    events: {},
    ops: capabilityOps('memory', {
      'memory.search': {
        ...app['memory.search'],
        tier: 'grant',
        effect: 'read',
        limits: capabilityLimits(MINUTE),
      },
      'memory.read': {
        ...app['memory.read'],
        tier: 'grant',
        effect: 'read',
        limits: capabilityLimits(MINUTE),
      },
      'memory.write': {
        ...app['memory.write'],
        tier: 'grant',
        effect: 'write',
        limits: capabilityLimits(MINUTE),
        unavailable: {
          reason:
            'The memory store offers no way to add an entry outside a run. Use agent.run to ask the agent to remember it.',
        },
      },
    }),
  }),
  web: capabilityModule({
    id: 'web',
    host: 'service',
    consumers: PLUGINS,
    events: {},
    ops: capabilityOps('web', {
      'web.search': {
        ...app['web.search'],
        tier: 'grant',
        effect: 'read',
        limits: capabilityLimits(MINUTE),
      },
      // The host shortens a long page's text so the answer fits the transport bound.
      'web.fetch': {
        ...app['web.fetch'],
        tier: 'grant',
        effect: 'read',
        limits: capabilityLimits(2 * MINUTE),
      },
    }),
  }),
  net: capabilityModule({
    id: 'net',
    host: 'service',
    consumers: PLUGINS,
    events: {},
    ops: capabilityOps('net', {
      'net.fetch': {
        input: NetFetchInputSchema,
        output: NetFetchOutputSchema,
        tier: 'grant',
        effect: 'act',
        // Redirects included; the body is capped at `NET_FETCH_MAX_BODY_BYTES` (C8).
        limits: capabilityLimits(2 * MINUTE),
      },
    }),
  }),
  // Tools a server's policy guards (`approveTools`) need a consent per plugin and tool on top of
  // the module's; the MCP host names that subject (`<server>/<tool>`).
  mcp: capabilityModule({
    id: 'mcp',
    host: 'external',
    consumers: PLUGINS,
    events: {},
    ops: capabilityOps('mcp', {
      // Lists every enabled server in turn, and each may have to launch or connect first.
      'mcp.listTools': {
        ...app['mcp.listTools'],
        tier: 'grant',
        effect: 'read',
        limits: capabilityLimits(5 * MINUTE),
      },
      // An MCP request times out after a minute without progress; progress keeps a long tool
      // going up to this bound.
      'mcp.callTool': {
        ...app['mcp.callTool'],
        tier: 'grant',
        effect: 'act',
        limits: capabilityLimits(10 * MINUTE),
      },
    }),
  }),
  ...CAPABILITY_SHELL_MODULES,
  // A plugin notice is queued by the service, which the shell pulls like task notices and posts
  // under the person's notification preferences.
  notifications: capabilityModule({
    id: 'notifications',
    host: 'service',
    consumers: PLUGINS,
    events: {},
    ops: capabilityOps('notifications', {
      'notifications.show': {
        input: NotificationShowInputSchema,
        output: CapabilityEmptySchema,
        tier: 'grant',
        effect: 'act',
        limits: capabilityLimits(MINUTE),
      },
    }),
  }),
  // The service keeps each plugin's menu bar status item; the shell draws it.
  status: capabilityModule({
    id: 'status',
    host: 'service',
    consumers: PLUGINS,
    events: {},
    ops: capabilityOps('status', {
      'status.set': {
        input: StatusSetInputSchema,
        output: CapabilityEmptySchema,
        tier: 'open',
        effect: 'write',
        limits: capabilityLimits(MINUTE),
      },
    }),
  }),
  // A runtime opens its own view or surface only while a command the user started runs (U6); the
  // service host checks that, so the op itself needs no consent.
  ui: capabilityModule({
    id: 'ui',
    host: 'service',
    consumers: ['plugin-runtime'],
    events: {},
    ops: capabilityOps('ui', {
      'ui.open': {
        input: UiOpenInputSchema,
        output: CapabilityEmptySchema,
        tier: 'open',
        effect: 'act',
        limits: capabilityLimits(MINUTE),
      },
    }),
  }),
  // Open only within the caller's own scope: its host resolves resources by owner.
  resources: capabilityModule({
    id: 'resources',
    host: 'service',
    consumers: ['task', 'plugin-runtime', 'plugin-surface'],
    events: {},
    ops: capabilityOps('resources', {
      'resources.read': {
        input: ResourceReadInputSchema,
        output: ResourceReadOutputSchema,
        tier: 'open',
        effect: 'read',
        limits: capabilityLimits(MINUTE),
      },
      'resources.write': {
        input: ResourceWriteInputSchema,
        output: ResourceRefSchema,
        tier: 'open',
        effect: 'write',
        limits: capabilityLimits(MINUTE),
      },
    }),
  }),
  computer: capabilityModule({
    id: 'computer',
    host: 'service',
    consumers: ['task'],
    events: {},
    ops: {},
  }),
} as const satisfies { [M in CapabilityModuleId]: { id: M } };

export type CapabilityModules = typeof CAPABILITY_MODULES;
/** The op ids of module `M`. */
export type CapabilityOpIdOf<M extends CapabilityModuleId> = keyof CapabilityModules[M]['ops'] &
  string;
/** The event ids of module `M`. */
export type CapabilityEventIdOf<M extends CapabilityModuleId> =
  keyof CapabilityModules[M]['events'] & string;
