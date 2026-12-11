import { useCallback, useMemo } from 'react';
import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  builtinEntryId,
  CONTRIBUTION_SLOTS,
  layoutKey,
  SLOTS,
  type AppLanguage,
  type ContributionBuiltinEntry,
  type ContributionEntry,
  type ContributionSlotId,
  type SlotContributions,
  type UiContributionsResponse,
} from '@atd/agent-contracts';
import { isAppLanguage } from '../../client/settings-contract';
import type { ServiceBridge } from '../../client/service/ipc';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { serviceListQuery, useServiceStatus } from '../service/use-service';

/** What a window knows of the slots' entries (`GET /v1/ui/contributions`). */
export interface Contributions {
  /**
   * The entries `slot` shows, in their arranged order, hidden ones left out. Before the first
   * answer (and without the desktop bridge) it is the slot's built-ins in their default order, so
   * a host draws what it always drew while the service is away. The same array comes back until
   * the answer changes.
   */
  entries: (slot: ContributionSlotId) => readonly ContributionEntry[];
  /** The whole answer, hidden entries included (the Interface layout page); empty before it. */
  slots: readonly SlotContributions[];
  /** Whether an answer arrived; later failures keep it. */
  loaded: boolean;
}

/** A slot's own entries in default order, all shown: what hosts draw before the first answer. */
function defaultEntries(slot: ContributionSlotId): ContributionBuiltinEntry[] {
  return SLOTS[slot].builtins.map(({ name, hideable }) => {
    const id = builtinEntryId(name);
    return { kind: 'builtin', id, key: layoutKey(slot, id), hidden: false, name, hideable };
  });
}

/** Built once, so a host's memoized reads of the defaults keep their identity. */
const DEFAULT_ENTRIES: ReadonlyMap<ContributionSlotId, readonly ContributionEntry[]> = new Map(
  CONTRIBUTION_SLOTS.map((slot) => [slot, defaultEntries(slot)]),
);
const NONE: readonly ContributionEntry[] = [];

const read = (language: AppLanguage) => (bridge: ServiceBridge) => bridge.uiContributions(language);

function contributionsQuery(language: AppLanguage, connected: boolean) {
  return queryOptions({
    ...serviceListQuery<UiContributionsResponse>(
      [...bridgeKeys.contributions, language],
      read(language),
      connected,
    ),
    // Only the `contributions` event, a reconnect or another language read it again.
    staleTime: Infinity,
    meta: { errorToast: false },
  });
}

/**
 * Reads the answer in `language` outside React, before a window's first frame, so what summarizes
 * it (General › Interface layout) paints the answer instead of a loading line that it replaces a
 * moment later. It does not wait for the page's own status: a new window's stream reports
 * `connecting` until its first frame, while the relay already answers reads. When the service is
 * away the relay answers 503 at once and the read fails quietly, leaving the hook to read once the
 * stream connects.
 */
export async function readContributions(language: AppLanguage): Promise<void> {
  await queryClient.fetchQuery(contributionsQuery(language, true));
}

/**
 * The slots' built-in and plugin entries with plugin text in the window's language, read once
 * per language while the service is connected and shared by every host of the window. The bridge
 * cache reads it again on the service's `contributions` event (plugins, commands, `layout` or
 * `language` changed) and after a reconnect. A failed read stays quiet and keeps the last answer,
 * as does a language switch until the new answer arrives, so entries never blink out.
 */
export function useContributions(): Contributions {
  const { i18n } = useTranslation();
  const resolved = i18n.resolvedLanguage;
  const language: AppLanguage = resolved !== undefined && isAppLanguage(resolved) ? resolved : 'en';
  const connected = useServiceStatus().status?.state === 'connected';
  const { data } = useQuery(
    { ...contributionsQuery(language, connected), placeholderData: keepPreviousData },
    queryClient,
  );
  const slots = useMemo(() => data?.slots ?? [], [data]);
  // One array per slot and answer, so hosts can memoize on what `entries` returns.
  const shown = useMemo(
    () => new Map(slots.map(({ slot, entries }) => [slot, entries.filter((e) => !e.hidden)])),
    [slots],
  );
  const entries = useCallback(
    (slot: ContributionSlotId) => shown.get(slot) ?? DEFAULT_ENTRIES.get(slot) ?? NONE,
    [shown],
  );
  return { entries, slots, loaded: data !== undefined };
}

/** The plugin command entries among `entries`, in order. */
export function commandEntries(
  entries: readonly ContributionEntry[],
): Extract<ContributionEntry, { kind: 'command' }>[] {
  return entries.filter((entry) => entry.kind === 'command');
}

/** Whether the slot's built-in `name` shows among `entries` (not hidden by the user or a plugin). */
export function showsBuiltin(entries: readonly ContributionEntry[], name: string): boolean {
  return entries.some((entry) => entry.kind === 'builtin' && entry.name === name);
}
