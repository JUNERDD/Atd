import {
  capabilityTierOf,
  hookTierOf,
  sameHook,
  type PluginPermissionChange,
} from '@atd/agent-contracts';
import type { CapabilityDeclaration, HookDeclaration, PermissionDiff } from '@atd/plugin-kit';
import { hasWrongMode } from './hooks/mode-diagnostics.js';

/** The executables a hook adds; hooks are listed as hooks, not again as code. */
const HOOK_EXECUTABLE = 'hook:';

function capabilityChanges(
  diff: PermissionDiff,
  current: readonly CapabilityDeclaration[],
  text: (value: string) => string,
): PluginPermissionChange[] {
  const row = (
    change: 'added' | 'removed',
    item: CapabilityDeclaration,
  ): PluginPermissionChange => {
    const tier = capabilityTierOf(item.op);
    return {
      section: 'permissions',
      change,
      id: item.op,
      ...(tier ? { tier } : {}),
      purpose: text(item.purpose),
      ...(item.hosts ? { to: [...item.hosts] } : {}),
    };
  };
  const touched = new Set(
    [...diff.capabilities.added, ...diff.capabilities.removed].map((c) => c.op),
  );
  // A host change of an op both revisions declare: the hosts before and after.
  const hostChanges = current.flatMap((item): PluginPermissionChange[] => {
    if (!item.hosts || touched.has(item.op)) return [];
    const added = item.hosts.filter((host) => diff.hosts.added.includes(host));
    const removed = diff.hosts.removed;
    if (!added.length && !removed.length) return [];
    const tier = capabilityTierOf(item.op);
    return [
      {
        section: 'permissions',
        change: 'changed',
        id: item.op,
        ...(tier ? { tier } : {}),
        purpose: text(item.purpose),
        from: [...item.hosts.filter((host) => !added.includes(host)), ...removed],
        to: [...item.hosts],
      },
    ];
  });
  return [
    ...diff.capabilities.added.map((item) => row('added', item)),
    ...hostChanges,
    ...diff.capabilities.removed.map((item) => row('removed', item)),
  ];
}

/**
 * The hook rows. A subscription in a mode its event never runs in grants nothing, so it is no row:
 * its plugin's page reports it (hooks/mode-diagnostics.ts).
 */
function hookChanges(diff: PermissionDiff): PluginPermissionChange[] {
  const added = diff.hooks.added.filter((hook) => !hasWrongMode(hook));
  const removed = diff.hooks.removed.filter((hook) => !hasWrongMode(hook));
  // A changed declaration appears once in each list; it reads as one change.
  const row = (change: PluginPermissionChange['change'], hook: HookDeclaration) => {
    const tier = hookTierOf(hook.event);
    return {
      section: 'hooks' as const,
      change,
      id: hook.event,
      ...(tier ? { tier } : {}),
      hook,
    };
  };
  const changed = (hook: HookDeclaration) => removed.some((before) => sameHook(before, hook));
  return [
    ...added.map((hook) => row(changed(hook) ? 'changed' : 'added', hook)),
    ...removed
      .filter((hook) => !added.some((after) => sameHook(after, hook)))
      .map((hook) => row('removed', hook)),
  ];
}

/**
 * The rows of "Changes since you approved": what the current revision adds to, changes in or drops
 * from the reviewed scope (plugin-kit `PermissionDiff`), purposes in the UI language.
 */
export function permissionChanges(
  diff: PermissionDiff,
  current: readonly CapabilityDeclaration[],
  text: (value: string) => string,
): PluginPermissionChange[] {
  const code = (change: 'added' | 'removed', entries: readonly string[]) =>
    entries
      .filter((entry) => !entry.startsWith(HOOK_EXECUTABLE))
      .map((id): PluginPermissionChange => ({ section: 'code', change, id }));
  return [
    ...capabilityChanges(diff, current, text),
    ...hookChanges(diff),
    ...code('added', diff.executables.added),
    ...code('removed', diff.executables.removed),
    ...diff.kinds.added.map((kind): PluginPermissionChange => ({
      section: 'kinds',
      change: 'added',
      id: kind,
      kind,
    })),
    ...diff.kinds.removed.map((kind): PluginPermissionChange => ({
      section: 'kinds',
      change: 'removed',
      id: kind,
      kind,
    })),
  ];
}
