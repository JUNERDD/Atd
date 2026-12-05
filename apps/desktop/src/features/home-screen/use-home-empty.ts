import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type {
  AppLanguage,
  HomeEmptyCandidate,
  HomeEmptySetting,
  UiContributionsResponse,
} from '@atd/agent-contracts';
import { isAppLanguage } from '../../client/settings-contract';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { serviceListQuery, useServiceStatus } from '../service/use-service';

const NONE: readonly HomeEmptyCandidate[] = [];

/**
 * What can fill the home's empty state (`UiContributionsResponse.homeEmpty`): the home views and
 * `homeEmpty` surfaces of enabled plugins, with their text in the window's language. It is the
 * same answer the slots' entries come from (`useContributions`, same key and refresh: the
 * service's `contributions` event, a reconnect, another language), so it is read once per window.
 */
export function useHomeEmptyCandidates(): {
  candidates: readonly HomeEmptyCandidate[];
  loaded: boolean;
} {
  const { i18n } = useTranslation();
  const resolved = i18n.resolvedLanguage;
  const language: AppLanguage = resolved !== undefined && isAppLanguage(resolved) ? resolved : 'en';
  const connected = useServiceStatus().status?.state === 'connected';
  const { data } = useQuery(
    {
      ...serviceListQuery<UiContributionsResponse>(
        [...bridgeKeys.contributions, language],
        (bridge) => bridge.uiContributions(language),
        connected,
      ),
      staleTime: Infinity,
      placeholderData: keepPreviousData,
      meta: { errorToast: false },
    },
    queryClient,
  );
  return { candidates: data?.homeEmpty ?? NONE, loaded: data !== undefined };
}

/** Whether `candidate` is what `setting` names. */
export function isChosen(setting: HomeEmptySetting, candidate: HomeEmptyCandidate): boolean {
  if (setting === null || setting.pluginId !== candidate.pluginId) return false;
  return setting.kind === 'view'
    ? candidate.kind === 'view' && candidate.view === setting.view
    : candidate.kind === 'surface' && candidate.surface === setting.surface;
}

/**
 * The candidate the home shows in place of its welcome block: the one `setting` names while it is
 * available (its plugin on and still offering it), else null for the built-in block.
 */
export function useHomeEmptyChoice(setting: HomeEmptySetting): HomeEmptyCandidate | null {
  const { candidates } = useHomeEmptyCandidates();
  if (setting === null) return null;
  return candidates.find((candidate) => isChosen(setting, candidate)) ?? null;
}
