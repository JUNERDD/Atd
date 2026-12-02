import {
  capabilityModuleOf,
  capabilityTierOf,
  errorMessage,
  matchesCapabilityHost,
  strongestTier,
  type CapabilityConsentScope,
  type CapabilityConsentSubject,
  type CapabilityModuleDescriptor,
  type CapabilityPendingRequest,
  type CapabilityPluginConsumer,
  type CapabilityTier,
} from '@atd/agent-contracts';
import { auditUnattended } from '../unattended.js';
import { pluginConsumerOf, type CapabilityCaller, type TaskCaller } from './caller.js';
import type { CapabilityConsents, ConsentDraft } from './consents.js';
import { callCancelled, capabilityDenied } from './errors.js';
import type { ModuleRegistry, TaskApproval } from './registry.js';

/** One op or event a plugin declares in its permissions (cross-contract C2). */
export interface PluginCapabilityDeclaration {
  op: string;
  /** `net.fetch` only: host patterns (`example.com`, `*.example.com`). */
  hosts?: readonly string[] | undefined;
  /** Plain text or a `%key%` locale reference. */
  purpose: string;
}

/**
 * A plugin as authorization sees it, read again for every call so a disable, an update or a
 * review takes effect at once. `reviewedCapabilities` is the declaration the user last reviewed:
 * equal to `capabilities` unless the plugin waits for re-review (D7), when only ops and hosts in
 * both are usable.
 */
export interface PluginPermissionView {
  name: string;
  enabled: boolean;
  /** C3 hash of the current revision's permissions. */
  permissionsHash: string;
  capabilities: readonly PluginCapabilityDeclaration[];
  reviewedCapabilities: readonly PluginCapabilityDeclaration[];
}

/** The plugin host's side of authorization; undefined for a plugin that is not installed. */
export interface PluginPermissionSource {
  view(pluginId: string): PluginPermissionView | undefined;
}

/** Whether a window can show a consent prompt for this plugin consumer now. */
export interface CapabilityPrompts {
  canAsk(consumer: CapabilityPluginConsumer): boolean;
}

/** Guides the user to a consent nobody could be asked for at the time (a notification). */
export interface CapabilityNotifier {
  consentNeeded(request: CapabilityPendingRequest): void;
}

export interface AuthorizeDeps {
  modules: ModuleRegistry;
  plugins: PluginPermissionSource;
  consents: CapabilityConsents;
  prompts: CapabilityPrompts;
  notifier: CapabilityNotifier;
}

/** The op or event being authorized. */
export interface AuthorizeTarget {
  id: string;
  module: CapabilityModuleDescriptor;
  tier: CapabilityTier;
}

/** The host's authorization hooks, bound to the call's validated input. */
export interface AuthorizeHooks {
  taskApproval: () => TaskApproval | undefined;
  host: () => string | undefined;
  consentSubject: (
    signal: AbortSignal | undefined,
  ) => Promise<CapabilityConsentSubject | undefined>;
}

/** How a call was allowed, for its audit line; a refusal throws instead. */
export interface Authorized {
  via: string;
  subject?: string;
}

const UNATTENDED_GESTURE = (id: string) =>
  `${id} needs a person at the desktop, and an automation started this run without anyone present, so nothing was requested.`;

/** Authorizes one call or subscription of `caller` (its consumer kind was already checked). */
export function authorize(
  deps: AuthorizeDeps,
  caller: CapabilityCaller,
  target: AuthorizeTarget,
  hooks: AuthorizeHooks,
  signal: AbortSignal | undefined,
): Promise<Authorized> {
  if (caller.kind === 'renderer') return Promise.resolve({ via: 'trusted' });
  if (caller.kind === 'task') return authorizeTask(caller, target, hooks, signal);
  return authorizePlugin(deps, caller, target, hooks, signal);
}

/**
 * A task: `open` passes, a `gesture` is the person's own action (refused when nobody is present),
 * `grant` goes through the run's gate and `sensitive` asks every time (`askAlways`).
 */
async function authorizeTask(
  caller: TaskCaller,
  target: AuthorizeTarget,
  hooks: AuthorizeHooks,
  signal: AbortSignal | undefined,
): Promise<Authorized> {
  if (target.tier === 'open') return { via: 'open' };
  if (target.tier === 'gesture') {
    if (!caller.unattended()) return { via: 'gesture' };
    const { taskId, runId } = caller;
    auditUnattended(caller.audit, {
      taskId,
      runId,
      tool: target.id,
      kind: 'desktop',
      title: target.id,
    });
    throw capabilityDenied(UNATTENDED_GESTURE(target.id));
  }
  const approval = hooks.taskApproval();
  if (!approval) throw capabilityDenied(`Tasks cannot use ${target.id}: it has no approval scope.`);
  try {
    const outcome = await caller.gate({
      toolCallId: caller.toolCallId,
      ...approval,
      signal,
      askAlways: target.tier === 'sensitive',
    });
    return { via: `gate:${outcome}` };
  } catch (error) {
    if (signal?.aborted) throw callCancelled();
    throw capabilityDenied(errorMessage(error));
  }
}

/**
 * Whether `caller` may reach `host` with `target` now, by the rule `authorizePlugin` applies to a
 * call's first host, without asking anyone: a redirect or follow-up request cannot prompt, so a
 * host only a new consent could allow is refused. Only plugins have host rules.
 */
export function reachesHost(
  deps: Pick<AuthorizeDeps, 'plugins' | 'consents'>,
  caller: CapabilityCaller,
  target: AuthorizeTarget,
  host: string,
): boolean {
  if (caller.kind !== 'plugin-runtime' && caller.kind !== 'plugin-surface') return false;
  const view = deps.plugins.view(caller.pluginId);
  if (!view?.enabled) return false;
  const declared = view.capabilities.find((item) => item.op === target.id);
  const reviewed = view.reviewedCapabilities.find((item) => item.op === target.id);
  if (!declared || !reviewed) return false;
  if (!matchesCapabilityHost(host, declared.hosts ?? [])) return false;
  if (!matchesCapabilityHost(host, reviewed.hosts ?? [])) return false;
  if (target.tier === 'open' || target.tier === 'gesture') return true;
  const record = deps.consents.find({ pluginId: caller.pluginId, module: target.module.id });
  return (
    record !== undefined &&
    record.decision !== 'denied' &&
    record.scope.ops.includes(target.id) &&
    matchesCapabilityHost(host, record.scope.hosts ?? [])
  );
}

/**
 * A plugin: it must be enabled and declare the op (and the host it reaches) in both its current
 * and its last reviewed permissions. `open` and `gesture` then pass; `grant` and `sensitive` need
 * the user's consent for the module, plus one for the op's subject when its host names one.
 */
async function authorizePlugin(
  deps: AuthorizeDeps,
  caller: CapabilityPluginConsumer,
  target: AuthorizeTarget,
  hooks: AuthorizeHooks,
  signal: AbortSignal | undefined,
): Promise<Authorized> {
  const view = deps.plugins.view(caller.pluginId);
  if (!view?.enabled) throw capabilityDenied(`Plugin ${caller.pluginId} is not enabled.`);
  const declared = view.capabilities.find((item) => item.op === target.id);
  if (!declared) throw capabilityDenied(`${view.name} does not declare ${target.id}.`);
  const reviewed = view.reviewedCapabilities.find((item) => item.op === target.id);
  if (!reviewed)
    throw capabilityDenied(
      `${view.name} added ${target.id} in an update that was not reviewed yet.`,
      'review-plugin',
    );
  const host = hooks.host();
  if (host !== undefined) {
    if (!matchesCapabilityHost(host, declared.hosts ?? []))
      throw capabilityDenied(`${view.name} does not declare access to ${host}.`);
    if (!matchesCapabilityHost(host, reviewed.hosts ?? []))
      throw capabilityDenied(
        `${view.name} added access to ${host} in an update that was not reviewed yet.`,
        'review-plugin',
      );
  }
  if (target.tier === 'open' || target.tier === 'gesture') return { via: target.tier };
  await requireConsent(deps, caller, view, target, undefined, host, signal);
  const subject = await hooks.consentSubject(signal);
  if (!subject) return { via: 'consent' };
  await requireConsent(deps, caller, view, target, subject, host, signal);
  return { via: 'consent', subject: subject.key };
}

/**
 * Requires a granted consent whose recorded scope covers the op (and host). Without one it asks:
 * it waits for the answer when a window can show the prompt, and otherwise leaves the request
 * waiting in Atd, notifies the user and refuses at once.
 */
async function requireConsent(
  deps: AuthorizeDeps,
  caller: CapabilityPluginConsumer,
  view: PluginPermissionView,
  target: AuthorizeTarget,
  subject: CapabilityConsentSubject | undefined,
  host: string | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  const key = { pluginId: caller.pluginId, module: target.module.id, subject: subject?.key };
  const label = subject?.label ?? target.module.id;
  // A consent never authorizes beyond the scope it recorded, whatever hash it was given for (C3).
  const state = () => {
    const record = deps.consents.find(key);
    if (!record) return 'ask';
    if (record.decision === 'denied') return 'denied';
    const hosts = record.scope.hosts ?? [];
    const inScope =
      record.scope.ops.includes(target.id) &&
      (host === undefined || matchesCapabilityHost(host, hosts));
    return inScope ? 'granted' : 'ask';
  };
  let current = state();
  if (current === 'ask') {
    const draft = consentDraft(caller, view, target, subject);
    if (!deps.prompts.canAsk(draft.consumer)) {
      deps.notifier.consentNeeded(await deps.consents.raise(draft));
      throw capabilityDenied(
        `${view.name} needs your permission to use ${label}. Answer the request in Atd.`,
        'grant-access',
      );
    }
    await deps.consents.request(draft, signal);
    current = state();
  }
  if (current !== 'granted')
    throw capabilityDenied(`The user did not allow ${view.name} to use ${label}.`);
}

/**
 * What one module consent of a plugin covers: every op and event of `module` it declares in both
 * its current and its reviewed permissions and the registry knows (ids it does not know grant
 * nothing), with the declared hosts the review covered. Authorization's prompt and the consent
 * overview (plugins/consent-overview.ts) both record this scope, so consents compare alike.
 */
export function moduleConsentScope(
  view: Pick<PluginPermissionView, 'capabilities' | 'reviewedCapabilities'>,
  module: string,
): {
  covered: PluginCapabilityDeclaration[];
  tiers: CapabilityTier[];
  scope: CapabilityConsentScope;
} {
  const reviewed = reviewedByOp(view);
  const covered = view.capabilities.filter(
    (item) =>
      capabilityModuleOf(item.op) === module &&
      reviewed.has(item.op) &&
      capabilityTierOf(item.op) !== undefined,
  );
  const tiers = covered.flatMap((item) => capabilityTierOf(item.op) ?? []);
  return { covered, tiers, scope: scopeOf(covered, reviewed) };
}

function reviewedByOp(
  view: Pick<PluginPermissionView, 'reviewedCapabilities'>,
): Map<string, PluginCapabilityDeclaration> {
  return new Map(view.reviewedCapabilities.map((item) => [item.op, item]));
}

/** The ops of `covered` with their declared hosts the review also covered. */
function scopeOf(
  covered: readonly PluginCapabilityDeclaration[],
  reviewed: ReadonlyMap<string, PluginCapabilityDeclaration>,
): CapabilityConsentScope {
  const hosts = new Set<string>();
  for (const item of covered) {
    const allowed = reviewed.get(item.op)?.hosts ?? [];
    for (const pattern of item.hosts ?? []) if (allowed.includes(pattern)) hosts.add(pattern);
  }
  return { ops: covered.map((item) => item.op), ...(hosts.size ? { hosts: [...hosts] } : {}) };
}

/** What a subject consent covers: the op alone, at the op's tier. */
function subjectConsentScope(view: PluginPermissionView, target: AuthorizeTarget) {
  const covered = view.capabilities.filter((item) => item.op === target.id);
  return { covered, tiers: [target.tier], scope: scopeOf(covered, reviewedByOp(view)) };
}

/**
 * The request a prompt shows: for a module, its `moduleConsentScope` with the purposes; for a
 * subject, the op alone at the op's tier.
 */
function consentDraft(
  caller: CapabilityPluginConsumer,
  view: PluginPermissionView,
  target: AuthorizeTarget,
  subject: CapabilityConsentSubject | undefined,
): ConsentDraft {
  const { covered, tiers, scope } = subject
    ? subjectConsentScope(view, target)
    : moduleConsentScope(view, target.module.id);
  return {
    pluginId: caller.pluginId,
    pluginName: view.name,
    module: target.module.id,
    ...(subject ? { subject } : {}),
    op: target.id,
    consumer: pluginConsumerOf(caller),
    tier: strongestTier(tiers),
    scope,
    purposes: covered.map((item) => ({ op: item.op, purpose: item.purpose.slice(0, 2000) })),
    permissionsHash: view.permissionsHash,
  };
}
