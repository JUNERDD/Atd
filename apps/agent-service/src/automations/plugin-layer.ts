import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  Automation,
  AutomationAction,
  AutomationDelivery,
  AutomationDraft,
  AutomationPluginSource,
  AutomationPolicy,
  AutomationTrigger,
} from '@atd/agent-contracts';
import type { AutomationsFile, PluginAutomationLocal } from './files.js';

/**
 * The plugin layer of the automations: installed plugins' automations, listed and run beside the
 * saved ones. Their plugin owns the name, trigger and action, read again after every plugin
 * change (plugins/automations.ts); this Mac keeps only what the person chose for them
 * (`PluginAutomationLocal`). The store reads through `mergeLayer` and writes through `splitLayer`,
 * so the engine, the run records in `state.json` (by automation id) and the edits treat a plugin
 * automation as any other, and no write can change what its plugin owns.
 */

/** One plugin automation as its plugin defines it now. */
export interface PluginAutomationSource {
  /** `pluginAutomationId` of the qualified item name. */
  id: string;
  plugin: AutomationPluginSource;
  name: string;
  trigger: AutomationTrigger;
  action: AutomationAction;
  /** When its plugin was installed: the dates of one nobody has set up yet. */
  since: string;
}

export type PluginLayer = readonly PluginAutomationSource[];

/** The id of a plugin automation: `pla_` + a hash of its qualified name, stable across updates. */
export function pluginAutomationId(qualifiedName: string): string {
  return `pla_${createHash('sha256').update(qualifiedName).digest('hex').slice(0, 32)}`;
}

/**
 * What a plugin automation offers before the person sets it up, as the editor does for a new one:
 * actions the review would ask about are declined (`auto`), memory is searched, no folder is
 * readable, a run takes half an hour at most and a missed occurrence runs once, late.
 */
const DEFAULT_POLICY: AutomationPolicy = {
  permissionTier: 'auto',
  memory: true,
  folderIds: [],
  maxDurationMinutes: 30,
  missedRuns: 'runOnce',
};
const DEFAULT_DELIVERY: AutomationDelivery = { notify: 'whenNew', includePreviousResult: true };

function materialize(
  source: PluginAutomationSource,
  local: PluginAutomationLocal | undefined,
): Automation {
  return {
    id: source.id,
    // Revision 1 is the state before set-up; every save moves past it (`splitLayer`).
    revision: local?.revision ?? 1,
    name: source.name,
    enabled: local?.enabled ?? false,
    trigger: source.trigger,
    action: source.action,
    policy: structuredClone(local?.policy ?? DEFAULT_POLICY),
    delivery: structuredClone(local?.delivery ?? DEFAULT_DELIVERY),
    createdBy: 'plugin',
    plugin: source.plugin,
    createdAt: local?.createdAt ?? source.since,
    updatedAt: local?.updatedAt ?? source.since,
  };
}

/** The definitions every reader sees: the saved automations, then the layer's. */
export function mergeLayer(saved: AutomationsFile, layer: PluginLayer): AutomationsFile {
  const { plugins, ...file } = saved;
  return {
    ...file,
    automations: [
      ...saved.automations,
      ...layer.map((source) => materialize(source, plugins?.[source.plugin.item])),
    ],
  };
}

type LocalEntries = AutomationsFile['plugins'];

/**
 * The file a merged draft saves: its own automations, and of each plugin automation only what the
 * person chose, once it was set up (its revision moved past 1). What its plugin owns is dropped,
 * and the entries of `saved` (the file's) that the layer no longer lists are kept as they were.
 */
export function splitLayer(
  merged: AutomationsFile,
  saved: LocalEntries,
  layer: PluginLayer,
): AutomationsFile {
  const sources = new Map(layer.map((source) => [source.id, source]));
  const plugins = { ...saved };
  for (const automation of merged.automations) {
    const source = sources.get(automation.id)?.plugin;
    if (!source || (automation.revision === 1 && !plugins[source.item])) continue;
    const { revision, enabled, policy, delivery, createdAt, updatedAt } = automation;
    const local = { revision, enabled, policy, delivery, createdAt, updatedAt };
    plugins[source.item] = { pluginId: source.pluginId, ...local };
  }
  const { plugins: _merged, ...file } = merged;
  return {
    ...file,
    automations: merged.automations.filter((automation) => !sources.has(automation.id)),
    ...(Object.keys(plugins).length ? { plugins } : {}),
  };
}

/**
 * The local entries without those of the plugin `pluginId`, and the automation ids they belonged
 * to: everything else this Mac keeps of them (run history, notices) is keyed by those ids.
 */
export function withoutPlugin(
  saved: LocalEntries,
  pluginId: string,
): { plugins: LocalEntries; ids: Set<string> } {
  const plugins = { ...saved };
  const ids = new Set<string>();
  for (const [item, local] of Object.entries(plugins)) {
    if (local.pluginId !== pluginId) continue;
    ids.add(pluginAutomationId(item));
    delete plugins[item];
  }
  return { plugins, ids };
}

/** The automations a person or the agent saved; the saved-automation limit counts only these. */
export function ownAutomations(automations: readonly Automation[]): Automation[] {
  return automations.filter((automation) => automation.createdBy !== 'plugin');
}

/**
 * Refuses an update of a plugin automation that changes what its plugin owns (its name, trigger
 * and action) or asks for computer use, which needs a grant only the person's own automations
 * can hold. Duplicating it gives an automation of the person's own, where both are possible.
 */
export function refusePluginEdit(current: Automation, draft: AutomationDraft): void {
  if (current.createdBy !== 'plugin') return;
  if (
    draft.name !== current.name ||
    !isDeepStrictEqual(draft.trigger, current.trigger) ||
    !isDeepStrictEqual(draft.action, current.action)
  )
    throw new TypeError(
      'Invalid automation: the name, trigger and action of an automation from a plugin come from the plugin; duplicate it as your own automation to change them.',
    );
  if (draft.policy.computer)
    throw new TypeError(
      'Invalid automation: an automation from a plugin cannot use the computer; duplicate it as your own automation to add that.',
    );
}

/** Refuses deleting a plugin automation: it lasts as long as its plugin item is on. */
export function refusePluginDelete(current: Automation): void {
  if (current.createdBy === 'plugin')
    throw new TypeError(
      "Invalid automation: an automation from a plugin cannot be deleted; turn it off, or turn the item off on its plugin's page.",
    );
}
