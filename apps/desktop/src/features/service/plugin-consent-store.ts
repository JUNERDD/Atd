import { useSyncExternalStore } from 'react';
import type {
  CapabilityModuleId,
  CapabilityPendingRequest,
  PluginPermissionsOverview,
} from '@atd/agent-contracts';
import { readPluginPermissions } from './use-plugin-consents';

/**
 * What the consent dialog asks. `enable`: turning a plugin on, which needs the modules it has not
 * been allowed, the resident grant, and shows the hooks turning it on allows. `allow`: one switch
 * of the plugin page turned back on. `pending`: a plugin call waiting for an answer. `settle`
 * learns whether the user allowed it; a dismissed ask settles false.
 */
export type ConsentAsk =
  | {
      kind: 'enable' | 'allow';
      overview: PluginPermissionsOverview;
      modules: readonly CapabilityModuleId[];
      resident: boolean;
      hooks: boolean;
      settle: (allowed: boolean) => void;
    }
  | { kind: 'pending'; request: CapabilityPendingRequest };

/**
 * The settings window's one consent dialog. Asks come from the plugin switches (`useExtensions`),
 * the plugin page and the waiting requests (`PluginConsentHost`); a new ask replaces the shown one,
 * which settles false. Waiting requests the user closed without answering stay closed for this
 * window, so they do not open again on every change; their plugin page still offers them.
 */
let shown: ConsentAsk | null = null;
/** Counts the asks, so each one opens with fresh dialog state. */
let seq = 0;
/** When the shown ask opened, in epoch milliseconds. */
let shownAt = 0;
const closedRequests = new Set<string>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Shows `ask` in the dialog. */
export function askConsent(ask: ConsentAsk) {
  if (shown && shown.kind !== 'pending') shown.settle(false);
  shown = ask;
  seq += 1;
  shownAt = Date.now();
  emit();
}

/** Closes `ask` if it is still shown; `allowed` settles a switch's ask. */
export function closeConsent(ask: ConsentAsk, allowed: boolean) {
  if (shown !== ask) return;
  shown = null;
  if (ask.kind === 'pending') closedRequests.add(ask.request.id);
  else ask.settle(allowed);
  emit();
}

/** The shown ask's number. */
export const consentSeq = () => seq;
/** When the shown ask opened: a list read before then cannot tell it stopped waiting. */
export const consentShownAt = () => shownAt;

/** Whether the user closed this waiting request without answering it in this window. */
export const wasClosed = (requestId: string) => closedRequests.has(requestId);

export function useConsentAsk(): ConsentAsk | null {
  return useSyncExternalStore(subscribe, () => shown);
}

/**
 * Asks what turning plugin `id` on needs (the service's `ask`) and answers whether to go on:
 * true at once when it needs nothing, else once the user allowed it in the dialog. Throws when its
 * permissions cannot be read, so the switch stays off.
 */
export async function confirmPluginEnable(id: string): Promise<boolean> {
  const overview = await readPluginPermissions(id);
  const { modules, resident, hooks } = overview.ask;
  if (!modules.length && !resident && !hooks) return true;
  return new Promise((settle) =>
    askConsent({ kind: 'enable', overview, modules, resident, hooks, settle }),
  );
}

/** Asks to allow one module, or the resident grant, again (a plugin page switch turned on). */
export function confirmPluginAllow(
  overview: PluginPermissionsOverview,
  target: { module: CapabilityModuleId } | { resident: true },
): Promise<boolean> {
  return new Promise((settle) =>
    askConsent({
      kind: 'allow',
      overview,
      modules: 'module' in target ? [target.module] : [],
      resident: !('module' in target),
      hooks: false,
      settle,
    }),
  );
}
