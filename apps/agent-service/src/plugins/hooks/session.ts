import type {
  PermissionTier,
  PluginHookRun,
  PluginHookRunKind,
  RunSnapshot,
} from '@atd/agent-contracts';
import type { Logger } from '../../logging.js';
import { HookDispatcher, type HookHost } from './dispatch.js';
import type { FrozenHook, SessionScope } from './frozen-set.js';

/**
 * One Pi session's plugin hooks (design §5): the set frozen when the session was built (the run
 * binding keys on it, so the session only serves runs with the same set), where the session runs,
 * the dispatcher whose pause state lasts as long as the session, and what payloads say about the
 * run. The policy and context extensions (policy-extension.ts, context-extension.ts) share it.
 */
export interface SessionHooks {
  hooks: readonly FrozenHook[];
  scope: SessionScope;
  dispatcher: HookDispatcher;
  run: HookRunSource;
  taskId: string;
  /** The execution its calls run under, as its gate reads forced asks (harness/forced-ask.ts). */
  executionId: () => string;
  /** This session's tools whose calls reach a confirm (harness/forced-ask-tools.ts). */
  confirming: ReadonlySet<string>;
  log: Logger;
}

/** What payloads say about the run a hook runs in. */
export interface HookRunSource {
  runId: () => string;
  kind: () => PluginHookRunKind;
  tier: () => PermissionTier;
  language: () => string;
}

/** A model as payloads name it. */
type NamedModel = { provider: string; id: string } | undefined;

/** What started a parent run: an automation, a saved command, or the person. */
export function runKindOf(snapshot: RunSnapshot): PluginHookRunKind {
  if (snapshot.trigger !== undefined) return 'automation';
  return snapshot.fromCommand ? 'command' : 'task';
}

export function modelName(model: NamedModel): string {
  return model ? `${model.provider}/${model.id}` : '';
}

/** The `run` every payload carries. */
export function hookRun(
  session: Pick<SessionHooks, 'taskId' | 'run'>,
  model: NamedModel,
): PluginHookRun {
  const { run } = session;
  return {
    taskId: session.taskId,
    runId: run.runId(),
    kind: run.kind(),
    model: modelName(model),
    tier: run.tier(),
    language: run.language(),
  };
}

/** What building one session's hooks needs besides the dispatcher's host. */
export interface SessionHooksInput extends Omit<HookHost, 'appendEffect'> {
  hooks: readonly FrozenHook[];
  scope: SessionScope;
  run: HookRunSource;
  confirming: ReadonlySet<string>;
}

/**
 * A session's hooks, writing effects with `appendEffect` into that session: the parent's session
 * manager, or a child's `pi.appendEntry` (effects.ts `sessionEffects`).
 */
export function sessionHooks(
  input: SessionHooksInput,
  appendEffect: HookHost['appendEffect'],
): SessionHooks {
  const { hooks, scope, run, confirming, ...host } = input;
  return {
    hooks,
    scope,
    run,
    confirming,
    taskId: host.taskId,
    executionId: host.executionId,
    log: host.log,
    dispatcher: new HookDispatcher({ ...host, appendEffect }),
  };
}
