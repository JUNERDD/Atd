import type { RunView } from '../channel/payloads.ts';
import { getPlatformPolicy, type PlatformPolicy } from '../platform.ts';
import {
  ACTIVE_RUN_STATUSES,
  ENDED_RUN_STATUSES,
  canReply,
  type OptionsView,
  type PanelSurface,
  type PanelView,
  type SiteView,
  type SurfaceRun,
  type TabView,
} from '../messages/views.ts';
import { parseReply } from '../rich-text/parse.ts';
import { askShortcut } from './commands.ts';
import { effectivePrefs, type BackgroundState } from './store.ts';
import { webOrigin } from './urls.ts';

/**
 * The views the surfaces render (`messages/views.ts`), derived from the background state. Pure,
 * so every push of the same state produces the same view.
 */

export function isActiveStatus(status: RunView['status']): boolean {
  return ACTIVE_RUN_STATUSES.includes(status);
}

/** A run the person must act on: an approval, a sign-in, or their own hold (Take over). */
export function needsPerson(status: RunView['status']): boolean {
  return status === 'attention' || status === 'held';
}

/**
 * The runs as the surfaces show them. While the channel is not ready an active run becomes
 * `disconnected`: its last known state, never claiming progress the worker cannot see.
 */
export function projectRuns(
  state: BackgroundState,
  policy: PlatformPolicy = getPlatformPolicy(),
): RunView[] {
  const runs = policy.sitesEnabled
    ? state.runs
    : state.runs.map((run) => ({
        ...run,
        requests: run.requests.filter(
          (request) => request.kind !== 'confirmation' || request.access === undefined,
        ),
      }));
  if (state.connection === 'ready') return [...runs];
  return runs.map((run): RunView =>
    isActiveStatus(run.status) ? { ...run, status: 'disconnected' } : run,
  );
}

/** A run as the surfaces get it: its reply, if it has one, with the tree they render. */
export function surfaceRun(run: RunView): SurfaceRun {
  const { result, ...rest } = run;
  if (!result) return rest;
  return { ...rest, result: { ...result, blocks: parseReply(result.text) } };
}

export function panelView(
  state: BackgroundState,
  fallbackBrowser: string,
  pageAuthorization?: string,
  policy: PlatformPolicy = getPlatformPolicy(),
): PanelView {
  return {
    ...(pageAuthorization === undefined ? {} : { pageAuthorization }),
    connection: state.connection,
    pairing: state.pairing,
    profileLabel: state.browser || fallbackBrowser,
    prefs: effectivePrefs(state.prefs),
    runs: projectRuns(state, policy).map(surfaceRun),
    sites: [...state.sites],
    askShortcut: askShortcut(state.shortcuts),
    outdated: state.outdated,
  };
}

/** The options page's view; `panel` is where Atd's panel opens in this browser (`panelSurface`). */
export function optionsView(
  state: BackgroundState,
  fallbackBrowser: string,
  panel: PanelSurface | null,
): OptionsView {
  return {
    connection: state.connection,
    pairing: state.pairing,
    profileLabel: state.browser || fallbackBrowser,
    prefs: effectivePrefs(state.prefs),
    settings: { ...state.settings },
    sites: [...state.sites],
    shortcuts: [...state.shortcuts],
    panel,
  };
}

/** What this worker knows of a tab's runs beyond the shell's `runs` (see `runForTab`). */
export interface TabRuns {
  localOnly?: boolean;
  /** Runs it tied to the tab: the one owning it, and runs asked from it without its page. */
  linked: readonly string[];
  /** Ended runs whose HUD left the tab (`HiddenRuns`). */
  hidden: ReadonlySet<string>;
}

/**
 * The run a tab shows: among the runs that list the tab or that this worker tied to it, the first
 * active one, else the first. The shell sends runs newest first, so that is the latest. An ended
 * run whose HUD already left the tab shows nothing rather than an older run.
 */
export function runForTab(
  runs: readonly RunView[],
  tabId: number,
  tabRuns: TabRuns,
): RunView | null {
  const mine = runs.filter(
    (run) => tabRuns.linked.includes(run.runId) || (!tabRuns.localOnly && run.tabs.includes(tabId)),
  );
  const run = mine.find((candidate) => isActiveStatus(candidate.status)) ?? mine[0] ?? null;
  if (run === null) return null;
  return ENDED_RUN_STATUSES.includes(run.status) && tabRuns.hidden.has(run.runId) ? null : run;
}

/** The run the tab's HUD shows (`runForTab` over the runs as the surfaces see them). */
export function shownRun(
  state: BackgroundState,
  tabId: number,
  tabRuns: TabRuns,
  policy: PlatformPolicy = getPlatformPolicy(),
): RunView | null {
  return runForTab(projectRuns(state, policy), tabId, tabRuns);
}

/**
 * The turns of `run`'s conversation before it, oldest first: the runs of its task that `runs`
 * (newest first, `run` among them) lists after it. Only a conversation this extension started
 * that has ended has them, for the HUD's reply card to page through, and they leave a tab with it
 * (`run.dismiss`, `run.hide`); a run still writing its reply has none, so its updates do not parse
 * the conversation's earlier replies again each time.
 */
export function earlierTurns(runs: readonly RunView[], run: RunView): RunView[] {
  if (!canReply(run)) return [];
  const at = runs.findIndex((listed) => listed.runId === run.runId);
  if (at === -1) return [];
  return runs
    .slice(at + 1)
    .filter((turn) => turn.taskId === run.taskId)
    .reverse();
}

/** One tab's view; `tabRuns` as for `runForTab`, `panel` where Atd's panel opens from it. */
export function tabView(
  state: BackgroundState,
  tabId: number,
  url: string,
  tabRuns: TabRuns,
  panel: PanelSurface | null,
  policy: PlatformPolicy = getPlatformPolicy(),
): TabView {
  const runs = projectRuns(state, policy);
  const run = runForTab(runs, tabId, tabRuns);
  return {
    tabId,
    connection: state.connection,
    paired: state.pairing.state === 'paired',
    prefs: effectivePrefs(state.prefs),
    run: run === null ? null : surfaceRun(run),
    earlier:
      run === null
        ? []
        : earlierTurns(runs, run)
            .filter((turn) => !tabRuns.localOnly || tabRuns.linked.includes(turn.runId))
            .map(surfaceRun),
    busy: runs.some((run) => isActiveStatus(run.status)),
    site: policy.sitesEnabled ? siteView(url, state.sites) : null,
    panel,
  };
}

/** The tab's site when it is an http(s) page (the only pages a site binding can cover). */
export function siteView(url: string, sites: readonly string[]): SiteView | null {
  const origin = webOrigin(url);
  if (origin === undefined) return null;
  return { origin: origin.origin, host: origin.host, allowed: sites.includes(origin.origin) };
}
