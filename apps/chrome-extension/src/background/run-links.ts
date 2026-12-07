import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { RunView } from '../channel/payloads.ts';
import type { PageSelection } from '../messages/page-selection.ts';
import { getPlatformPolicy, type PlatformPolicy } from '../platform.ts';
import { isActiveStatus } from './projection.ts';
import type { BackgroundDiagReporter } from '../diagnostics/recorder.ts';

/**
 * The runs this extension's asks started, each tied to the tab it was asked from (`ask.accepted`
 * names the run of a request id `PendingRequests` remembers). The tie decides two things:
 *
 * - `tab.hand` is honored only for the tab an ask with its page came from. Atd hands no other
 *   tab: everything else a run uses it opens itself (`tab.open`, `Target.createTarget`).
 * - An ask without its page still shows its run in that tab's HUD (and lets the HUD's controls
 *   act on it), but the run never owns the tab: no group, no debugger, no `tab.state`.
 *
 * Links live in `chrome.storage.session`, so a restarted worker keeps them, until their run leaves
 * the `runs` snapshot (or never appears in one) or their tab closes.
 */

const SESSION_KEY = 'atd.runLinks';
/** An accepted run no snapshot has listed yet is kept this long (the snapshot follows at once). */
const UNLISTED_MS = 60_000;

const LinkSchema = Type.Object({
  runId: Type.String({ minLength: 1 }),
  tabId: Type.Integer({ minimum: 0 }),
  withPage: Type.Boolean(),
  at: Type.Number(),
  listed: Type.Boolean(),
});
export interface RunPageSelection extends PageSelection {
  tabId: number;
  runId: string;
  requestId: string;
  documentId?: string;
  windowId?: number;
}
type Link = Static<typeof LinkSchema> & { selection?: RunPageSelection };

export class RunLinks {
  private readonly links = new Map<string, Link>();
  private persistScheduled = false;
  private readonly changed: () => void;
  private readonly policy: PlatformPolicy;

  /** `changed` is told whenever which runs a tab shows may have changed. */
  constructor(changed: () => void, policy: PlatformPolicy = getPlatformPolicy()) {
    this.changed = changed;
    this.policy = policy;
  }

  async restore(onDiagnostic?: BackgroundDiagReporter): Promise<void> {
    const stored = await chrome.storage.session.get(SESSION_KEY);
    const value: unknown = stored[SESSION_KEY];
    if (!Value.Check(Type.Array(LinkSchema), value)) {
      if (value !== undefined) {
        onDiagnostic?.({
          level: 'warn',
          cat: 'storage',
          code: 'invalid_run_links',
          msg: 'Ignored invalid stored run-links state',
        });
      }
      return;
    }
    for (const link of value)
      if (!this.policy.selectedCaptureOnly || !link.withPage) {
        // Accept an old session record only for display; it carries no document authority.
        const { runId, tabId, withPage, at, listed } = link;
        this.links.set(runId, { runId, tabId, withPage, at, listed });
      }
  }

  /** Atd accepted an ask from `tabId` (`withPage`: the ask carried the tab's page). */
  accepted(runId: string, tabId: number, withPage: boolean, selection?: RunPageSelection): void {
    if (selection !== undefined) this.revokePage(tabId);
    this.links.set(runId, {
      runId,
      tabId,
      withPage,
      at: Date.now(),
      listed: false,
      ...(selection === undefined ? {} : { selection }),
    });
    this.update();
  }

  /** Whether `tab.hand {runId, tabId}` answers an ask with its page from that tab. */
  mayHand(runId: string, tabId: number): boolean {
    if (!this.policy.fullTabOwnership) return false;
    const link = this.links.get(runId);
    return link?.withPage === true && link.tabId === tabId;
  }

  selected(runId: string, tabId: number): RunPageSelection | undefined {
    const selection = this.links.get(runId)?.selection;
    return selection?.tabId === tabId ? selection : undefined;
  }

  revokePage(tabId?: number): void {
    let changed = false;
    for (const [runId, link] of this.links)
      if (link.selection !== undefined && (tabId === undefined || link.tabId === tabId)) {
        this.links.delete(runId);
        changed = true;
      }
    if (changed) this.update();
  }

  /** Runs asked from the tab without its page: its HUD shows them though they do not own it. */
  displayRuns(tabId: number): string[] {
    return [...this.links.values()]
      .filter((link) => !link.withPage && link.tabId === tabId)
      .map((link) => link.runId);
  }

  /** A `runs` snapshot: a run it no longer lists is over, and so is its link. */
  applyRuns(runs: readonly RunView[]): void {
    const listed = new Map(runs.map((run) => [run.runId, run.status]));
    const now = Date.now();
    let changed = false;
    for (const [runId, link] of this.links) {
      const status = listed.get(runId);
      if (status !== undefined && link.selection !== undefined && !isActiveStatus(status)) {
        this.links.delete(runId);
        changed = true;
      } else if (status !== undefined) {
        changed ||= !link.listed;
        link.listed = true;
      } else if (link.listed || now - link.at > UNLISTED_MS) {
        this.links.delete(runId);
        changed = true;
      }
    }
    if (changed) this.update();
  }

  tabClosed(tabId: number): void {
    let changed = false;
    for (const [runId, link] of this.links)
      if (link.tabId === tabId) {
        this.links.delete(runId);
        changed = true;
      }
    if (changed) this.update();
  }

  /** `tabs.onReplaced`: the links move to the tab's new id. */
  tabReplaced(removedTabId: number, addedTabId: number): void {
    let changed = false;
    for (const link of this.links.values())
      if (link.tabId === removedTabId) {
        link.tabId = addedTabId;
        changed = true;
      }
    if (changed) this.update();
  }

  private update(): void {
    this.changed();
    if (this.persistScheduled) return;
    this.persistScheduled = true;
    queueMicrotask(() => {
      this.persistScheduled = false;
      chrome.storage.session
        .set({
          [SESSION_KEY]: [...this.links.values()].filter(
            (link) => !this.policy.selectedCaptureOnly || !link.withPage,
          ),
        })
        .catch((error: unknown) => console.warn('[atd] could not keep the runs of asks', error));
    });
  }
}
