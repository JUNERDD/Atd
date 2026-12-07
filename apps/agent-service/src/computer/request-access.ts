import {
  COMPUTER_MAX_RUN_BINDINGS,
  isChromeBinding,
  type ComputerAccessTarget,
  type ComputerError,
  type ComputerTargetKind,
  type TargetBindingContent,
} from '@atd/agent-contracts';
import {
  auditComputer,
  envelopeFor,
  refuse,
  type CallBase,
  type CallContext,
  type ToolAnswer,
} from './call-context.js';
import { accessObservation, type AccessWait } from './access-observation.js';
import {
  chromeSiteBinding,
  onPreparedBrowser,
  preparedEngine,
  preparedTarget,
} from './chrome-channel.js';
import { computerDetails } from './details.js';
import { CHROME_RECONNECT } from './refusals.js';
import { replyValue, wrongKind } from './operations.js';
import { activityTarget } from './activity-call.js';

/** The binding kind each access target resolves to. */
const KIND_FOR_TARGET: Readonly<Record<ComputerAccessTarget['kind'], ComputerTargetKind>> = {
  application: 'native',
  website: 'browser',
};

/**
 * Resolve the real target first, then authorize access through the task's existing gate. Opening
 * is always in the background: the host opens the target without bringing anything forward
 * (`accessOpened.activated` says when opening it made an app active anyway, such as a browser
 * that had to start), and refuses with `noBackgroundRoute` (`openBrowser`) when it cannot. A
 * website opens in the browser the call names, else where chrome-channel.ts routes it without
 * asking anyone; the host is asked for exactly that browser and its candidate must be on it.
 */
export async function requestAccess(
  base: CallBase,
  target: ComputerAccessTarget,
  reason: string,
  waitFor?: AccessWait,
): Promise<ToolAnswer> {
  if (
    base.unattended ||
    base.snapshot.computer?.grant ||
    base.snapshot.computer?.trial ||
    !base.executionId.startsWith('root:')
  )
    refuse(base, 'Only an attended parent task can request new computer access.');
  const { runtime, runId } = base;
  const kind = KIND_FOR_TARGET[target.kind];
  const prepared = preparedTarget(target, base.snapshot.computer, {
    saved: runtime.bindings.list(),
    allows: (binding) => runtime.access.allows(binding),
    held: (runtime.access.effective(runId, base.snapshot.computer)?.bindingIds ?? []).flatMap(
      (bindingId) => runtime.bindings.get(bindingId) ?? [],
    ),
  });
  // Only a website's engine is an add-on: the browser engine, which also drives the person's
  // own Chrome through Atd for Chrome.
  const engine = preparedEngine(prepared);
  if (!(await runtime.ensureEngineInstalled(engine, base.signal)))
    refuse(
      base,
      runtime.engineUnavailableReason(
        engine,
        "This website needs the browser engine, which is not installed (it also drives the person's own Chrome through Atd for Chrome): the person installs it in Settings → Computer use → Engines, then request access again.",
      ),
    );
  const computer = runtime.access.effective(runId, base.snapshot.computer) ?? { bindingIds: [] };
  const ctx: CallContext = { ...base, computer, scope: { ok: true, mode: 'free' } };
  const candidate = replyValue(
    ctx,
    await runtime.coordinator.request(
      envelopeFor(ctx, 30_000),
      { kind: 'prepareAccess', target: prepared },
      { signal: ctx.signal, timeoutMs: 30_000 },
    ),
    'requestAccess',
  );
  if (candidate.kind !== 'accessCandidate') wrongKind(ctx, 'requestAccess');
  const { content } = candidate;
  if (content.kind !== kind) refuse(ctx, 'The host resolved a different target kind.');
  if (!onPreparedBrowser(prepared, content))
    refuse(ctx, 'The host resolved the website in a different browser than the one requested.');
  runtime.activity.target(base, activityTarget(content));
  let binding = runtime.access.matching(content, runId);
  if (
    (!binding || !computer.bindingIds.includes(binding.bindingId)) &&
    computer.bindingIds.length >= COMPUTER_MAX_RUN_BINDINGS
  )
    refuse(ctx, `A run can access at most ${COMPUTER_MAX_RUN_BINDINGS} computer targets.`);
  const persistent = ctx.tier !== 'manual';
  const reused =
    binding &&
    (runtime.access.inRun(runId, binding) || (persistent && runtime.access.allows(binding)));
  if (!reused) {
    await ctx.gate({
      toolCallId: ctx.toolCallId,
      scope: {
        tool: 'computerAccess',
        target: content,
        persistence: persistent ? 'saved' : 'run',
      },
      title: `Allow computer access to ${content.label}`,
      detail: reason,
      signal: ctx.signal,
      sessionGrant: false,
      // A new site in the person's own Chrome is theirs to allow (or the popup's switch): no tier
      // or review grants it.
      ...(isChromeBinding(content) ? { askAlways: true } : {}),
    });
  }
  try {
    ctx.signal?.throwIfAborted();
    if (
      !binding ||
      (persistent && !runtime.bindings.list().some((b) => b.bindingId === binding?.bindingId))
    )
      binding = persistent
        ? await saveAccessBinding(runtime, content)
        : runtime.bindings.saveTemporary(runId, content);
    ctx.signal?.throwIfAborted();
    if (!runtime.bindings.matches(binding.bindingId, binding.hash))
      refuse(ctx, 'The target was removed or changed while access was being approved.');
    runtime.activity.target(base, activityTarget(binding, binding.bindingId));
    await runtime.access.allow(runId, binding, persistent);
    ctx.signal?.throwIfAborted();
    if (
      !runtime.bindings.matches(binding.bindingId, binding.hash) ||
      !runtime.access.inRun(runId, binding)
    )
      refuse(ctx, 'The target authorization was revoked.');
    ctx.computer = runtime.access.effective(runId, computer) ?? computer;
    const opened = replyValue(
      ctx,
      await runtime.coordinator.request(
        envelopeFor(ctx, 30_000),
        {
          kind: 'openAccess',
          binding,
          ...(prepared.kind === 'website' && prepared.browser === 'chrome'
            ? { requestedUrl: prepared.url }
            : {}),
          // A manual run reusing a previously saved profile must not delete that profile.
          persistent: runtime.bindings.list().some((b) => b.bindingId === binding?.bindingId),
        },
        { signal: ctx.signal, timeoutMs: 30_000, bindingId: binding.bindingId },
      ),
      'requestAccess',
      binding.bindingId,
    );
    if (opened.kind !== 'accessOpened') wrongKind(ctx, 'requestAccess', binding.bindingId);
    auditComputer(ctx, reused ? 'access-reused' : 'access-approved', {
      bindingId: binding.bindingId,
      hash: binding.hash,
      persistence: persistent ? 'saved' : 'run',
      ...(opened.activated ? { activated: true } : {}),
    });
    const { bindingId } = binding;
    const { resolved, preview, readiness } = await accessObservation(ctx, bindingId, waitFor);
    const { image, resourceId, snapshot, ...observation } = preview;
    const error = resolved.unavailable.find((item) => item.bindingId === bindingId)?.error;

    return {
      text: JSON.stringify({
        access: {
          bindingId: binding.bindingId,
          label: binding.label,
          persistence: persistent ? 'saved' : 'run',
          // Opening it made an app active anyway (a browser that had to start): the person saw it.
          ...(opened.activated ? { activated: true } : {}),
        },
        ...resolved,
        ...observation,
        ...(readiness ? { readiness } : {}),
        next:
          'nextObservation' in preview
            ? 'Inspect the returned nextObservation and image. If ready and sufficient to locate the next input, continue directly with act using its targetRefId and observationRefId, plus a postcondition for any click or other invoke or submit. If still loading, missing needed locator information or contradictory, observe again. No targets call is needed.'
            : resolved.targets.length
              ? 'Access was approved. The first observation is unavailable; observe the target.'
              : unavailableNext(error),
      }),
      ...(image ? { image } : {}),
      ...(snapshot ? { snapshot } : {}),
      details: computerDetails({
        op: 'requestAccess',
        bindingId: binding.bindingId,
        target: binding.label,
        error,
        resourceIds: resourceId ? [resourceId] : [],
      }),
    };
  } finally {
    // Cancellation may finish while a durable grant write is still pending.
    if (ctx.signal?.aborted) runtime.access.forget(runId);
  }
}

/** A simultaneous site switch or approval may already have registered this Chrome site. */
function saveAccessBinding(runtime: CallBase['runtime'], content: TargetBindingContent) {
  if (content.kind !== 'browser' || content.channel !== 'chrome')
    return runtime.bindings.save({ content });
  const [origin, ...otherOrigins] = content.allowedOrigins;
  if (origin === undefined || otherOrigins.length) return runtime.bindings.save({ content });
  return runtime.bindings.findOrSave(
    (saved) => chromeSiteBinding(saved, content.profileId, origin),
    content,
  );
}

/** A refusal during resolution is not evidence that the app is still starting. */
function unavailableNext(error: ComputerError | undefined): string {
  if (!error || (error.code === 'targetUnavailable' && !error.reason)) return NOT_READY;
  const reason = error.reason ? `${error.code}: ${error.reason}` : error.code;
  const next =
    error.reason === 'screenLocked'
      ? 'Ask the person to unlock the computer, not to do the app task themselves.'
      : error.reason === 'chromeDisconnected'
        ? CHROME_RECONNECT
        : 'Explain this limit and wait for its cause to change.';
  return `Access remains approved, but the target could not be resolved: ${error.message} (${reason}). ${next} This is not startup loading: do not retry it repeatedly or work around it with another tool. No target reference is available yet; resume with requestAccess after the cause is resolved.`;
}

/**
 * Access was approved but no target resolved. The model must not start or show the app itself:
 * that would change what the person has in front of them while they work.
 */
const NOT_READY =
  'Access was approved, but the target is not ready yet. An app that was not running starts in the background and can take a few seconds to show its window: call requestAccess again to continue. Never open, activate or switch to the target yourself, such as with open or AppleScript in a shell: that would bring it in front of the person while they work. If it is still unavailable, tell the person.';
