import type { HookMode, HookScope } from '@atd/plugin-kit/model';
import {
  CAPABILITY_ANY_HOST,
  CAPABILITY_MODULE_IDS,
  capabilityModuleOf,
  isCapabilityModuleId,
  strongestTier,
  type CapabilityModuleId,
  type CapabilityTier,
} from './capabilities.js';
import type { CapabilityModuleDescriptor } from './capabilities-descriptors.js';
import { CAPABILITY_MODULES } from './capabilities-modules.js';
import type {
  PluginHookPermission,
  PluginModulePermission,
  PluginPermissionEntry,
  PluginPermissionGroup,
} from './plugin-consent-ui.js';
import { isPluginHookEvent, PLUGIN_HOOK_EVENT_SPECS, PLUGIN_HOOK_EVENTS } from './plugin-hooks.js';

/**
 * How a plugin's declared permissions read by tier (design §3), for the install preview, the
 * consent dialog and the plugin page. Tiers come from the static registry (`CAPABILITY_MODULES`)
 * and the hook table below, so the service and the renderer group a declaration the same way.
 */

/**
 * Hook events by tier (design §3): the ones that can read the conversation or tool content are
 * `sensitive`. Derived from the hook host's event table (plugin-hooks.ts), so an event missing
 * here is one this build does not dispatch, listed as unsupported rather than guessed into a tier.
 */
export const PLUGIN_HOOK_TIERS: Readonly<Record<string, 'grant' | 'sensitive'>> =
  Object.fromEntries(
    PLUGIN_HOOK_EVENTS.map((event) => [event, PLUGIN_HOOK_EVENT_SPECS[event].tier]),
  );

/** The order tier groups are shown in: what needs the most care first. */
export const PERMISSION_TIER_ORDER: readonly CapabilityTier[] = [
  'sensitive',
  'grant',
  'gesture',
  'open',
];

/** The registry tier of a declared op or event id; undefined for an id this build does not know. */
export function capabilityTierOf(id: string): CapabilityTier | undefined {
  const moduleId = capabilityModuleOf(id);
  if (!isCapabilityModuleId(moduleId)) return undefined;
  const module: CapabilityModuleDescriptor = CAPABILITY_MODULES[moduleId];
  if (Object.hasOwn(module.ops, id)) return module.ops[id]?.tier;
  if (Object.hasOwn(module.events, id)) return module.events[id]?.tier;
  return undefined;
}

/** The tier of a hook event; undefined for an event this build does not dispatch. */
export function hookTierOf(event: string): 'grant' | 'sensitive' | undefined {
  return Object.hasOwn(PLUGIN_HOOK_TIERS, event) ? PLUGIN_HOOK_TIERS[event] : undefined;
}

/** Whether a tier needs the user's consent before a plugin uses it. */
export function needsConsent(tier: CapabilityTier): tier is 'grant' | 'sensitive' {
  return tier === 'grant' || tier === 'sensitive';
}

/** A declared capability (plugin-kit `CapabilityDeclaration`, or authorization's view of one). */
export interface DeclaredCapability {
  op: string;
  hosts?: readonly string[] | undefined;
  /** As shown: the service resolves `%key%` references before grouping. */
  purpose: string;
}

/**
 * Whether a hook subscription names an event this build dispatches, in the mode that event never
 * runs in (C35). Such a hook never runs: it is a mistake the plugin's diagnostics report, not a
 * permission to consent to, so the permission list leaves it out.
 */
export function hookModeMismatch(hook: { event: string; mode: HookMode }): boolean {
  return isPluginHookEvent(hook.event) && PLUGIN_HOOK_EVENT_SPECS[hook.event].mode !== hook.mode;
}

/** A declared hook subscription (plugin-kit `HookDeclaration`). */
export interface DeclaredHook {
  event: string;
  mode: HookMode;
  scopes?: readonly HookScope[] | undefined;
}

/** Two hook declarations name the same subscription when their event and mode match. */
export const sameHook = (a: DeclaredHook, b: DeclaredHook) =>
  a.event === b.event && a.mode === b.mode;

/** What a plugin declares, and (for an installed plugin) what the user last reviewed. */
export interface PermissionDeclarations {
  capabilities: readonly DeclaredCapability[];
  hooks: readonly DeclaredHook[];
  /** Present when its runtime asks to keep running (C12), with whether the user allowed it. */
  resident?: { granted: boolean } | undefined;
  /** The reviewed declarations; absent when everything shown is what the user is reviewing. */
  reviewed?: Pick<PermissionDeclarations, 'capabilities' | 'hooks'> | undefined;
}

/** The tier groups of a declaration, and the ids this build does not know. */
export interface PermissionGrouping {
  groups: PluginPermissionGroup[];
  unsupported: string[];
}

function moduleEntries(input: PermissionDeclarations, unsupported: string[]) {
  const reviewed = input.reviewed;
  const byModule = new Map<CapabilityModuleId, PluginModulePermission>();
  for (const declared of input.capabilities) {
    const tier = capabilityTierOf(declared.op);
    const moduleId = capabilityModuleOf(declared.op);
    if (tier === undefined || !isCapabilityModuleId(moduleId)) {
      unsupported.push(declared.op);
      continue;
    }
    const entry = byModule.get(moduleId) ?? {
      kind: 'module' as const,
      module: moduleId,
      tier,
      ops: [],
      anyHost: false,
      subjects: [],
    };
    entry.ops.push({
      op: declared.op,
      tier,
      purpose: declared.purpose,
      ...(declared.hosts ? { hosts: [...declared.hosts] } : {}),
      reviewed: !reviewed || reviewed.capabilities.some((item) => item.op === declared.op),
    });
    entry.tier = strongestTier(entry.ops.map((op) => op.tier));
    entry.anyHost ||= declared.hosts?.includes(CAPABILITY_ANY_HOST) ?? false;
    byModule.set(moduleId, entry);
  }
  return CAPABILITY_MODULE_IDS.flatMap((id) => byModule.get(id) ?? []);
}

function hookEntries(input: PermissionDeclarations, unsupported: string[]) {
  const reviewed = input.reviewed;
  return input.hooks.flatMap((hook): PluginHookPermission[] => {
    const tier = hookTierOf(hook.event);
    if (tier === undefined) {
      unsupported.push(hook.event);
      return [];
    }
    if (hookModeMismatch(hook)) return [];
    return [
      {
        kind: 'hook',
        event: hook.event,
        mode: hook.mode,
        ...(hook.scopes ? { scopes: [...hook.scopes] } : {}),
        tier,
        reviewed: !reviewed || reviewed.hooks.some((item) => sameHook(item, hook)),
      },
    ];
  });
}

/**
 * Groups a plugin's declared capabilities (one entry per module, which is what a consent covers),
 * hooks and resident request by tier, in `PERMISSION_TIER_ORDER`, leaving out empty tiers. Module
 * entries carry no consent state here; the service adds it for an installed plugin.
 */
export function pluginPermissionGroups(input: PermissionDeclarations): PermissionGrouping {
  const unsupported: string[] = [];
  const entries: PluginPermissionEntry[] = [
    ...moduleEntries(input, unsupported),
    ...hookEntries(input, unsupported),
    ...(input.resident
      ? [{ kind: 'resident' as const, tier: 'grant' as const, granted: input.resident.granted }]
      : []),
  ];
  const groups = PERMISSION_TIER_ORDER.flatMap((tier) => {
    const inTier = entries.filter((entry) => entry.tier === tier);
    return inTier.length ? [{ tier, entries: inTier }] : [];
  });
  return { groups, unsupported: [...new Set(unsupported)] };
}
