import {
  ANY_HOST,
  type AtdPermissions,
  type CapabilityDeclaration,
  type HookDeclaration,
} from '../model/atd.js';
import { COMPONENT_KINDS, type ComponentKind, type PluginComponent } from '../model/kinds.js';
import type { NormalizedPlugin } from '../model/manifest.js';
import {
  BASELINE_REVIEWED_SCOPE,
  type AllowedScope,
  type PermissionDiff,
  type PluginFingerprint,
  type PluginReviewStatus,
  type ReviewScope,
  type ReviewedScope,
} from '../model/review.js';
import { canonicalJson } from './canonical.js';
import { itemExecutable, pluginPermissions, requiresRuntime } from './executables.js';

/**
 * Review decisions (D7). A scope covers another when every capability, `net.fetch` host, hook
 * (event, mode and scopes), executable and kind of the other is in it. Coverage, not hash
 * equality, decides `needs-review`: a narrower revision, or one whose purpose texts changed,
 * stays reviewed.
 */

/** A revision's reviewable scope, with its hash and runtime executable. */
export interface CurrentScope extends ReviewScope {
  permissionsHash: string;
  /** `runtime:<entry>`, or null without a runtime. */
  runtime: string | null;
}

export function currentScope(
  plugin: NormalizedPlugin,
  fingerprint: PluginFingerprint,
): CurrentScope {
  const present = new Set(plugin.components.map((component) => component.kind));
  return {
    permissions: pluginPermissions(plugin),
    executables: fingerprint.executables,
    kinds: COMPONENT_KINDS.filter((kind) => present.has(kind)),
    permissionsHash: fingerprint.permissionsHash,
    runtime: fingerprint.executables.find((entry) => entry.startsWith('runtime:')) ?? null,
  };
}

/**
 * `*` covers every host (C6); `*.example.com` covers its subdomains and narrower wildcards, never
 * `example.com` itself.
 */
function hostCovers(reviewed: string, host: string): boolean {
  if (reviewed === host || reviewed === ANY_HOST) return true;
  return reviewed.startsWith('*.') && host !== ANY_HOST && host.endsWith(reviewed.slice(1));
}

function capabilityCovered(
  reviewed: readonly CapabilityDeclaration[],
  capability: CapabilityDeclaration,
): CapabilityDeclaration | null {
  const match = reviewed.find((entry) => entry.op === capability.op);
  if (match === undefined) return null;
  if (capability.hosts === undefined) return capability;
  const hosts = capability.hosts.filter((host) =>
    (match.hosts ?? []).some((allowed) => hostCovers(allowed, host)),
  );
  if (hosts.length === 0) return null;
  return { ...capability, hosts };
}

function hookCovered(reviewed: readonly HookDeclaration[], hook: HookDeclaration): boolean {
  return reviewed.some(
    (entry) =>
      entry.event === hook.event &&
      entry.mode === hook.mode &&
      (entry.scopes === undefined
        ? hook.scopes === undefined
        : hook.scopes !== undefined && hook.scopes.every((scope) => entry.scopes?.includes(scope))),
  );
}

/** The part of `current` that `reviewed` covers. */
export function allowedScope(reviewed: ReviewScope, current: ReviewScope): AllowedScope {
  const executables = new Set(reviewed.executables);
  const kinds = new Set<ComponentKind>(reviewed.kinds);
  return {
    capabilities: current.permissions.capabilities.flatMap((capability) => {
      const allowed = capabilityCovered(reviewed.permissions.capabilities, capability);
      return allowed === null ? [] : [allowed];
    }),
    hooks: current.permissions.hooks.filter((hook) =>
      hookCovered(reviewed.permissions.hooks, hook),
    ),
    executables: current.executables.filter((entry) => executables.has(entry)),
    kinds: current.kinds.filter((kind) => kinds.has(kind)),
  };
}

/** Whether `reviewed` covers all of `current`. */
export function scopeCovers(reviewed: ReviewScope, current: ReviewScope): boolean {
  const allowed = allowedScope(reviewed, current);
  return canonicalJson(allowed) === canonicalJson(fullScope(current));
}

function fullScope(scope: ReviewScope): AllowedScope {
  return {
    capabilities: [...scope.permissions.capabilities],
    hooks: [...scope.permissions.hooks],
    executables: [...scope.executables],
    kinds: [...scope.kinds],
  };
}

function minus<T>(left: readonly T[], right: readonly T[], key: (value: T) => string): T[] {
  const keys = new Set(right.map(key));
  return left.filter((value) => !keys.has(key(value)));
}

function fetchHosts(scope: ReviewScope): string[] {
  return scope.permissions.capabilities.flatMap((capability) => capability.hosts ?? []);
}

/** The `net.fetch` hosts permissions reach, sorted and unique, as a review shows them. */
export function reviewHosts(permissions: AtdPermissions): { netHosts: string[]; anyHost: boolean } {
  const netHosts = [
    ...new Set(permissions.capabilities.flatMap((capability) => capability.hosts ?? [])),
  ].sort();
  return { netHosts, anyHost: netHosts.includes(ANY_HOST) };
}

/** What `to` adds and drops compared with `from`; `from` null means nothing was there before. */
export function permissionDiff(from: ReviewScope | null, to: ReviewScope): PermissionDiff {
  const before: ReviewScope = from ?? {
    permissions: { capabilities: [], hooks: [] },
    executables: [],
    kinds: [],
  };
  const op = (capability: CapabilityDeclaration) => capability.op;
  const self = (value: string) => value;
  return {
    capabilities: {
      added: minus(to.permissions.capabilities, before.permissions.capabilities, op),
      removed: minus(before.permissions.capabilities, to.permissions.capabilities, op),
    },
    hosts: {
      added: minus(fetchHosts(to), fetchHosts(before), self),
      removed: minus(fetchHosts(before), fetchHosts(to), self),
    },
    hooks: {
      added: minus(to.permissions.hooks, before.permissions.hooks, canonicalJson),
      removed: minus(before.permissions.hooks, to.permissions.hooks, canonicalJson),
    },
    executables: {
      added: minus(to.executables, before.executables, self),
      removed: minus(before.executables, to.executables, self),
    },
    kinds: {
      added: minus(to.kinds, before.kinds, self),
      removed: minus(before.kinds, to.kinds, self),
    },
  };
}

/**
 * The review status of a revision against the stored review (absent: the baseline scope). While
 * it needs review, `allowed` is what the reviewed scope still covers.
 */
export function reviewStatus(
  current: CurrentScope,
  stored: ReviewedScope | undefined,
): PluginReviewStatus {
  const reviewed = stored ?? BASELINE_REVIEWED_SCOPE;
  const covered = scopeCovers(reviewed, current);
  return {
    state: covered ? 'reviewed' : 'needs-review',
    permissionsHash: current.permissionsHash,
    ...(stored === undefined
      ? {}
      : { reviewedHash: stored.permissionsHash, reviewedRevision: stored.revision }),
    diff: permissionDiff(reviewed, current),
    allowed: covered ? fullScope(current) : allowedScope(reviewed, current),
  };
}

/** The record that marks `current` (of `revision`) as reviewed at `at`. */
export function reviewRecord(revision: string, current: CurrentScope, at: string): ReviewedScope {
  return {
    revision,
    permissionsHash: current.permissionsHash,
    permissions: current.permissions,
    executables: [...current.executables],
    kinds: [...current.kinds],
    reviewedAt: at,
  };
}

/** Whether an item stays within `allowed`: its kind, its executable and, if needed, the runtime. */
export function itemAllowed(
  component: PluginComponent,
  allowed: AllowedScope,
  runtime: string | null,
): boolean {
  if (!allowed.kinds.includes(component.kind)) return false;
  const executable = itemExecutable(component);
  if (executable !== null && !allowed.executables.includes(executable)) return false;
  if (requiresRuntime(component) && (runtime === null || !allowed.executables.includes(runtime))) {
    return false;
  }
  return (
    component.kind !== 'hook' ||
    allowed.hooks.some((hook) => hook.event === component.event && hook.mode === component.mode)
  );
}
