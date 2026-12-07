import type { RunView } from '../channel/payloads.ts';
import type { ExtensionFrameBody } from '../channel/protocol.ts';
import type { BackgroundDiagReporter } from '../diagnostics/recorder.ts';
import { sanitizeOrigin, summarizeError } from '../diagnostics/sanitize.ts';
import type { SelectedPage } from '../messages/page-selection.ts';
import { getPlatformPolicy, type PlatformPolicy } from '../platform.ts';
import type { ContentInjector } from './inject.ts';
import { clipText, type SendFrame } from './native.ts';
import type { OwnedTabs } from './owned-tabs.ts';
import type { Pointers } from './pointer.ts';
import type { RunPageSelection } from './run-links.ts';
import type { TabGroups } from './tab-group.ts';
import { isOpenableUrl } from './urls.ts';

type ReleaseReason = ExtensionFrameBody<'tab.released'>['reason'];

/** `chrome.debugger.getTargets` lists a new tab's target shortly after the tab exists. */
const TARGET_ATTEMPTS = 10;
const TARGET_RETRY_MS = 100;

export interface OwnershipDeps {
  owned: OwnedTabs;
  groups: TabGroups;
  injector: ContentInjector;
  pointers: Pointers;
  send: SendFrame;
  policy?: PlatformPolicy;
  onDiagnostic?: BackgroundDiagReporter;
  targetRetryMs?: number;
  currentPage?: (selection: RunPageSelection) => Promise<SelectedPage | undefined>;
}

/**
 * Taking and letting go of tabs (D9), with every Chrome side effect: the Atd group, the tab's
 * CDP target id, the content script for its HUD, and the frames that keep the shell informed
 * (`tab.handed`, `tab.opened`, `tab.state`, `tab.released`). Debugger attachments follow from
 * ownership changes through `OwnedTabs.onChange` (translator.ts).
 */
export class Ownership {
  private readonly deps: OwnershipDeps;
  private readonly policy: PlatformPolicy;

  constructor(deps: OwnershipDeps) {
    this.deps = deps;
    this.policy = deps.policy ?? getPlatformPolicy();
  }

  /**
   * `tab.hand` (only for the tab an ask with its page came from, see shell-frames.ts): the run
   * takes the tab it was asked from. Ownership is recorded before anything is awaited, so a worker
   * command arriving meanwhile already sees the tab. The shell then learns the tab's target and
   * URL (`tab.handed`, then `tab.state`) before the slower grouping and injection: until it knows
   * the URL, its access check does not see that the run has the page and would open it again. A
   * repeated hand for the same run only reports the tab again.
   */
  async hand(runId: string, tabId: number, selection?: RunPageSelection): Promise<void> {
    if (this.policy.selectedCaptureOnly && !(await this.checkSelection(selection))) return;
    if (this.deps.owned.wasReleased(runId, tabId)) {
      console.info(`[atd] tab ${tabId} was released from its run; it is not taken back`);
      this.diag(
        'info',
        'tab_hand_skipped',
        'Tab was previously released from run; not taken back',
        { runId, tabId },
      );
      return;
    }
    const existing = this.deps.owned.get(tabId);
    if (existing?.runId !== runId || existing.selection !== selection)
      this.deps.owned.own(tabId, runId, undefined, selection);
    const entry = this.deps.owned.get(tabId);
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (tab === undefined) {
      if (this.deps.owned.get(tabId) !== entry) return;
      this.diag('warn', 'tab_hand_missing', 'Tab closed before tab.hand completed', {
        runId,
        tabId,
      });
      return this.release(tabId, 'closed');
    }
    const targetId = await this.resolveTarget(tabId);
    const page = selection === undefined ? undefined : await this.checkSelection(selection);
    if (this.deps.owned.get(tabId) !== entry) return;
    if (selection !== undefined && page === undefined) return this.release(tabId, 'detached');
    if (targetId !== undefined) {
      this.deps.send({ t: 'tab.handed', runId, tabId, targetId });
      const origin = sanitizeOrigin(page?.url ?? tab.url);
      this.diag('info', 'tab_handed', 'Handed tab to run', {
        runId,
        tabId,
        targetId,
        ...(origin === undefined ? {} : { origin }),
      });
    }
    await this.reportState(tabId);
    if (this.deps.owned.get(tabId) !== entry) return;
    await this.deps.groups.take(tabId, tab.windowId);
    await this.letGoIfReleased(tabId);
    if (this.deps.owned.get(tabId) === entry) await this.deps.injector.ensure(tabId);
  }

  /** `tab.open`: a background tab in the run's group, answered by `tab.opened` or `tab.openFailed`. */
  async open(requestId: string, runId: string, url: string): Promise<void> {
    const origin = sanitizeOrigin(url);
    try {
      const tabId = await this.openForRun(runId, url);
      const targetId = this.deps.owned.get(tabId)?.targetId;
      if (targetId !== undefined) {
        this.deps.send({ t: 'tab.opened', requestId, tabId, targetId });
        return;
      }
      this.diag('warn', 'tab_open_failed', 'Opened tab has no page debugger target', {
        runId,
        tabId,
        ...(origin === undefined ? {} : { origin }),
      });
      this.deps.send({ t: 'tab.openFailed', requestId, reason: 'The tab has no debugger target.' });
    } catch (error) {
      console.warn('[atd] could not open a tab for the run', error);
      const reason = summarizeError(error, 'Could not open tab for run');
      this.diag('warn', 'tab_open_failed', reason, {
        runId,
        ...(origin === undefined ? {} : { origin }),
      });
      this.deps.send({ t: 'tab.openFailed', requestId, reason });
    }
  }

  /**
   * Opens `url` in a background tab of the run's window (where its tabs are) and owns it. Only
   * web pages: a run never opens browser or extension pages, files or scripts.
   */
  async openForRun(runId: string, url: string): Promise<number> {
    if (!isOpenableUrl(url)) throw new Error('Atd opens only web pages in Chrome.');
    const anchor = await this.runWindow(runId);
    const tab = await chrome.tabs.create({
      url,
      active: false,
      ...(anchor === undefined ? {} : { windowId: anchor }),
    });
    if (tab.id === undefined) throw new Error('Chrome opened no tab.');
    this.deps.owned.own(tab.id, runId, undefined);
    await this.attachTab(tab.id, tab.windowId);
    return tab.id;
  }

  /** `tabs.onCreated`: a popup (or tab) an owned tab of an active run opened joins that run. */
  async adoptOpened(tab: chrome.tabs.Tab): Promise<void> {
    if (!this.policy.fullTabOwnership || tab.id === undefined || tab.openerTabId === undefined)
      return;
    const opener = this.deps.owned.get(tab.openerTabId);
    if (opener === undefined || !this.deps.owned.isActiveRun(opener.runId)) return;
    this.deps.owned.own(tab.id, opener.runId, undefined);
    await this.attachTab(tab.id, tab.windowId);
  }

  /**
   * A `runs` snapshot: tabs of runs that ended or left it are let go (the shell needs no frame
   * for them), together, so Atd's grouping of them is undone at once (`TabGroups.letGo`): back
   * to the person's group and place they came from, or out of the Atd group. Tabs of runs still
   * active stay in it.
   */
  async applyRuns(runs: readonly RunView[]): Promise<void> {
    const dropped = this.deps.owned.applyRuns(runs);
    for (const tabId of dropped) this.deps.pointers.clear(tabId);
    await this.deps.groups.letGo(dropped);
  }

  /**
   * The tab left its run (`reason`): the shell hears why, and the run stops using it. A tab the
   * person closed or ungrouped stays where it is; one still in the Atd group leaves it, back to
   * the person's group and place it came from (`TabGroups.letGo`).
   */
  release(tabId: number, reason: ReleaseReason, notify = true): void {
    const entry = this.deps.owned.release(tabId);
    if (entry === undefined) return;
    this.deps.pointers.clear(tabId);
    if (notify) this.deps.send({ t: 'tab.released', tabId, reason });
    this.diag('info', 'tab_released', `Released tab (${reason})`, {
      runId: entry.runId,
      tabId,
      ...(entry.targetId === undefined ? {} : { targetId: entry.targetId }),
    });
    if (reason === 'closed' || reason === 'ungrouped') this.deps.groups.forgetTab(tabId);
    else void this.deps.groups.letGo([tabId]);
  }

  /**
   * `chrome.debugger.onDetach` for an owned tab. Cancel on Chrome's "started debugging" bar ends
   * every attachment at once, each reported as released by the person (the shell stops the run).
   * Any other detach of a tab that is gone releases it; a tab that still exists (it showed a page
   * Chrome keeps from extensions) stays owned and is attached again by `retryAttach`.
   */
  async debuggerDetached(
    tabId: number,
    reason: `${chrome.debugger.DetachReason}`,
    retryAttach: () => void,
  ): Promise<void> {
    if (this.deps.owned.get(tabId) === undefined) return;
    if (reason === 'canceled_by_user') return this.release(tabId, 'canceledByUser');
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (tab === undefined) this.release(tabId, 'detached');
    else retryAttach();
  }

  /** An owned tab's group changed: out of every Atd group means the person ungrouped it. */
  async groupChanged(tabId: number): Promise<void> {
    if (this.deps.owned.get(tabId) === undefined) return;
    // Grouping by the extension itself reports the new group before `tabs.group` resolves.
    await this.deps.groups.settled();
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (tab !== undefined && !this.deps.groups.isAtdGroup(tab.groupId))
      this.release(tabId, 'ungrouped');
  }

  /**
   * `tabs.onReplaced`: Chrome swapped the tab's contents under a new id. The run keeps the new
   * tab; the shell hears that the old id is gone and gets the new one's state.
   */
  async replaced(addedTabId: number, removedTabId: number): Promise<void> {
    if (!this.policy.fullTabOwnership) return this.release(removedTabId, 'closed');
    if (!this.deps.owned.replace(removedTabId, addedTabId)) return;
    this.deps.pointers.clear(removedTabId);
    this.deps.groups.replaceTab(removedTabId, addedTabId);
    this.deps.send({ t: 'tab.released', tabId: removedTabId, reason: 'closed' });
    const tab = await chrome.tabs.get(addedTabId).catch(() => undefined);
    if (tab === undefined) this.release(addedTabId, 'closed');
    else await this.attachTab(addedTabId, tab.windowId, true);
  }

  noteInput(tabId: number): void {
    if (this.deps.owned.noteInput(tabId)) void this.reportState(tabId);
  }

  /** `tab.state` for one owned tab (its run, URL, title, active and focused, last input). */
  async reportState(tabId: number): Promise<void> {
    const entry = this.deps.owned.get(tabId);
    if (entry === undefined) return;
    const selectedOnly = this.policy.selectedCaptureOnly;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (tab === undefined) {
      if (selectedOnly && this.deps.owned.get(tabId) === entry) this.release(tabId, 'detached');
      return;
    }
    const win = await chrome.windows.get(tab.windowId).catch(() => undefined);
    const page = selectedOnly ? await this.checkSelection(entry.selection) : undefined;
    if (this.deps.owned.get(tabId) !== entry) return;
    // In selected-document-only mode, reports take metadata only from the selected document.
    if (selectedOnly && (page === undefined || page.url !== tab.url))
      return this.release(tabId, 'detached');
    this.deps.send({
      t: 'tab.state',
      tabId,
      runId: entry.runId,
      ...(entry.targetId === undefined ? {} : { targetId: entry.targetId }),
      url: page?.url ?? clipText(tab.url),
      title: clipText(page?.title ?? tab.title),
      active: tab.active,
      focused: tab.active && win?.focused === true,
      ...(entry.lastInputAt === undefined ? {} : { lastInputAt: entry.lastInputAt }),
    });
  }

  /** `tab.state` for every owned tab (activation and window focus change several at once). */
  reportAll(): void {
    for (const tabId of this.deps.owned.ownedTabIds()) void this.reportState(tabId);
  }

  private checkSelection(selection?: RunPageSelection): Promise<SelectedPage | undefined> {
    return selection && this.deps.currentPage
      ? this.deps.currentPage(selection)
      : Promise.resolve(undefined);
  }

  private diag(
    level: 'info' | 'warn',
    code: string,
    msg: string,
    fields: { runId?: string; tabId?: number; targetId?: string; origin?: string } = {},
  ): void {
    this.deps.onDiagnostic?.({ level, cat: 'ownership', code, msg, ...fields });
  }

  /** Finishes claiming a newly opened, adopted, or replaced tab: group, target, optional HUD, state. */
  private async attachTab(tabId: number, windowId: number, inject = false): Promise<void> {
    await this.deps.groups.add(tabId, windowId);
    await this.letGoIfReleased(tabId);
    await this.resolveTarget(tabId);
    if (inject) await this.deps.injector.ensure(tabId);
    await this.reportState(tabId);
  }

  /**
   * Ownership can end while a group change waits its turn (a snapshot ends the run, Cancel on
   * Chrome's bar): its let-go then ran before the tab was grouped, so it runs again.
   */
  private async letGoIfReleased(tabId: number): Promise<void> {
    if (this.deps.owned.get(tabId) === undefined) await this.deps.groups.letGo([tabId]);
  }

  /** The tab's page CDP target id, recorded on its ownership. */
  private async resolveTarget(tabId: number): Promise<string | undefined> {
    const entry = this.deps.owned.get(tabId);
    const retryMs = this.deps.targetRetryMs ?? TARGET_RETRY_MS;
    let observedTypes: string[] = [];
    for (let attempt = 0; attempt < TARGET_ATTEMPTS; attempt += 1) {
      const targets = await chrome.debugger.getTargets();
      if (this.policy.selectedCaptureOnly && this.deps.owned.get(tabId) !== entry) return;
      const targetId = targets.find((t) => t.tabId === tabId && t.type === 'page')?.id;
      if (targetId !== undefined) {
        this.deps.owned.setTargetId(tabId, targetId);
        return targetId;
      }
      observedTypes = [...new Set(targets.filter((t) => t.tabId === tabId).map((t) => t.type))];
      if (attempt + 1 < TARGET_ATTEMPTS)
        await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
    const observed = observedTypes.length > 0 ? observedTypes.join(',') : 'none';
    console.warn(`[atd] found no page debugger target for tab ${tabId} (observed: ${observed})`);
    const runId = this.deps.owned.get(tabId)?.runId;
    this.diag(
      'warn',
      'no_page_target',
      `No page debugger target for tab; observed types: ${observed}`,
      {
        tabId,
        ...(runId === undefined ? {} : { runId }),
      },
    );
    return undefined;
  }

  /** The normal window holding one of the run's tabs, if any. */
  private async runWindow(runId: string): Promise<number | undefined> {
    for (const tabId of this.deps.owned.tabsOf(runId)) {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      const win = tab && (await chrome.windows.get(tab.windowId).catch(() => undefined));
      if (win?.type === 'normal' && win.id !== undefined) return win.id;
    }
    return undefined;
  }
}
