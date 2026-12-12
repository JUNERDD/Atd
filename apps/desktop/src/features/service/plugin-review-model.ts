import {
  capabilityTierOf,
  hookModeMismatch,
  hookTierOf,
  type PluginPermissionChange,
  type PluginSummary,
} from '@atd/agent-contracts';

export type ReviewComponentKind = NonNullable<PluginPermissionChange['kind']>;
export type PluginReviewStatus = NonNullable<PluginSummary['review']>;

export interface ReviewScopeSummary {
  /** Whether the update adds or expands capabilities, hosts, hooks, or executable code. */
  hasCapabilityExpansion: boolean;
  /** Whether any added or expanded permission/hook is sensitive. */
  hasSensitive: boolean;
  /** Total non-removed changes across capabilities, hooks, code, and content kinds. */
  expansionCount: number;
  /** Content kinds newly added by this revision. */
  addedKinds: ReviewComponentKind[];
}

/**
 * Classifies what a pending re-review actually expands, from the server's localized changes list
 * when loaded or synchronously from `plugin.review.diff` before the permissions query resolves.
 */
export function summarizeReviewScope(
  review: PluginReviewStatus,
  changes?: readonly PluginPermissionChange[] | null,
): ReviewScopeSummary {
  if (changes && changes.length > 0) {
    const active = changes.filter((item) => item.change !== 'removed');
    const capabilityActive = active.filter((item) => item.section !== 'kinds');
    const addedKinds = active
      .filter((item) => item.section === 'kinds')
      .map((item) => item.kind)
      .filter((kind): kind is ReviewComponentKind => Boolean(kind));
    return {
      hasCapabilityExpansion: capabilityActive.length > 0,
      hasSensitive: capabilityActive.some((item) => item.tier === 'sensitive'),
      expansionCount: active.length,
      addedKinds,
    };
  }
  const { diff } = review;
  const addedCaps = diff.capabilities.added;
  const addedHooks = diff.hooks.added.filter((hook) => !hookModeMismatch(hook));
  const coveredHosts = new Set(addedCaps.flatMap((item) => item.hosts ?? []));
  const extraHosts = diff.hosts.added.some((host) => !coveredHosts.has(host)) ? 1 : 0;
  const addedCode = diff.executables.added.filter((entry) => !entry.startsWith('hook:')).length;
  const capabilityCount = addedCaps.length + extraHosts + addedHooks.length + addedCode;
  const hasSensitive =
    addedCaps.some((item) => capabilityTierOf(item.op) === 'sensitive') ||
    addedHooks.some((hook) => hookTierOf(hook.event) === 'sensitive');
  return {
    hasCapabilityExpansion: capabilityCount > 0,
    hasSensitive,
    expansionCount: capabilityCount + diff.kinds.added.length,
    addedKinds: [...diff.kinds.added],
  };
}
