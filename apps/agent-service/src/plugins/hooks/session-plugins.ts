import type {
  ExtensionAPI,
  ExtensionFactory,
  SessionManager,
} from '@earendil-works/pi-coding-agent';
import { errorMessage, PLUGIN_EFFECT_ENTRY, type PermissionTier } from '@atd/agent-contracts';
import type { Gate } from '../../harness/gate.js';
import { CHILD_CONFIRMING_TOOLS, PARENT_CONFIRMING_TOOLS } from '../../harness/forced-ask-tools.js';
import type { SessionFactoryDeps } from '../../pi-session.js';
import type { ChildApprovals, ChildApprovalsRequest } from '../../subagents/approvals.js';
import { registerPluginTools } from '../tools/proxy.js';
import { registerContextHooks } from './context-extension.js';
import { sessionEffects } from './effects.js';
import type { FrozenHook, PluginAgentSet } from './frozen-set.js';
import { registerPolicyHooks } from './policy-extension.js';
import { runKindOf, sessionHooks, type SessionHooks, type SessionHooksInput } from './session.js';

/**
 * What a Pi session registers of its run's plugins (design §5): the hooks and tools its binding
 * froze (run-binding.ts), for the parent session and, through the child bridge, for each child.
 * A child's hooks run in the `subagent` scope under its own execution and tier, its effects land
 * in its own session, and its plugin tools pass its own gate; its ceiling admits them by name
 * (subagents/intersection.ts). Payloads name the language of the current run's material.
 */

export type SessionDeps = Pick<
  SessionFactoryDeps,
  'ctx' | 'taskId' | 'currentRunId' | 'executionId' | 'currentMaterial' | 'audit'
>;

/** Tells the person a plugin's hooks were paused; a notice that cannot be shown is logged. */
function pausedNotice(deps: SessionDeps): (hook: FrozenHook) => void {
  return (hook) => {
    try {
      deps.ctx.notices.show(hook.pluginId, {
        title: 'Plugin hooks paused',
        body: `${hook.pluginName} did not answer in time, so Atd stopped running its hooks in this task for now.`,
        tag: 'hooks-paused',
      });
    } catch (error) {
      deps.ctx.log.warn('A notice that plugin hooks were paused was not shown.', {
        taskId: deps.taskId,
        pluginId: hook.pluginId,
        error: errorMessage(error),
      });
    }
  };
}

/** What both kinds of session share of one session's hooks. */
function hooksInput(
  deps: SessionDeps,
  plugins: PluginAgentSet,
): Pick<SessionHooksInput, 'hooks' | 'taskId' | 'runtimes' | 'audit' | 'notifyPaused' | 'log'> {
  return {
    hooks: plugins.hooks,
    taskId: deps.taskId,
    runtimes: deps.ctx.runtimes,
    audit: deps.audit,
    notifyPaused: pausedNotice(deps),
    log: deps.ctx.log,
  };
}

/** The parent session's plugin extensions, in the order pi-session.ts registers them. */
export interface ParentPluginExtensions {
  /** Right after the plugin rules: `tool.before` and `input.transform`. */
  policy: ExtensionFactory;
  tools: ExtensionFactory;
  /** After the harness: prompt sections, context, results and observe hooks. */
  context: ExtensionFactory;
}

/** What the parent session's hooks are built on: its session manager and the tier it froze. */
export interface ParentSession {
  manager: SessionManager;
  tier: PermissionTier;
}

/**
 * The parent session's hooks; effects are written through the session manager, as the gate's
 * entries are. A manual compaction outside a run builds its own (compact-before.ts).
 */
export function parentSessionHooks(
  deps: SessionDeps,
  plugins: PluginAgentSet,
  session: ParentSession,
): SessionHooks {
  return sessionHooks(
    {
      ...hooksInput(deps, plugins),
      scope: 'parent',
      runId: deps.currentRunId,
      executionId: deps.executionId,
      confirming: PARENT_CONFIRMING_TOOLS,
      run: {
        runId: deps.currentRunId,
        kind: () => runKindOf(deps.ctx.ledger.run(deps.taskId, deps.currentRunId()).snapshot),
        tier: () => session.tier,
        language: () => deps.currentMaterial().pluginAgent.language,
      },
    },
    (record) => session.manager.appendCustomEntry(PLUGIN_EFFECT_ENTRY, record),
  );
}

/** The parent session's plugin hooks and tools; `gate` is the session's own (pi-session.ts). */
export function parentPluginExtensions(
  deps: SessionDeps,
  plugins: PluginAgentSet,
  session: ParentSession & { gate: Gate },
): ParentPluginExtensions {
  const hooks = parentSessionHooks(deps, plugins, session);
  const toolHost = { gate: session.gate, runtimes: deps.ctx.runtimes };
  return {
    policy: (pi) => registerPolicyHooks(pi, hooks),
    tools: (pi) => registerPluginTools(pi, plugins.tools, toolHost),
    context: (pi) => registerContextHooks(pi, hooks),
  };
}

/**
 * Registers one child's plugin hooks and tools on its `pi` (subagents/child-bridge.ts), after its
 * ceiling and the plugin rules, so those decide a call first.
 */
export function childPluginBuilder(
  deps: SessionDeps,
  plugins: PluginAgentSet,
  approvals: (child: ChildApprovalsRequest) => ChildApprovals,
): (child: ChildApprovalsRequest) => (pi: ExtensionAPI) => void {
  return (child) => (pi) => {
    const { gate, tier } = approvals(child);
    const hooks = sessionHooks(
      {
        ...hooksInput(deps, plugins),
        scope: 'subagent',
        runId: () => child.runId,
        executionId: () => child.executionId,
        confirming: CHILD_CONFIRMING_TOOLS,
        run: {
          runId: () => child.runId,
          kind: () => 'subagent',
          tier: () => tier,
          language: () => deps.currentMaterial().pluginAgent.language,
        },
      },
      sessionEffects(pi),
    );
    registerPolicyHooks(pi, hooks);
    registerPluginTools(pi, plugins.tools, { gate, runtimes: deps.ctx.runtimes });
    registerContextHooks(pi, hooks);
  };
}
