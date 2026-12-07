import type { RunView } from '../channel/payloads.ts';
import { samePageSelection, selectedPage } from '../messages/page-selection.ts';
import { ENDED_RUN_STATUSES } from '../messages/views.ts';
import type { HiddenRuns } from './hidden-runs.ts';
import type { TabRuns } from './projection.ts';
import type { RunPageSelection } from './run-links.ts';
import type { Store } from './store.ts';

/** A local HUD view expires with the shell's terminal-run retention. */
const KEEP_MS = 30 * 60_000;
const UNLISTED_MS = 60_000;
const MAX_TABS = 32;

interface DisplayEntry {
  scope: RunPageSelection & { documentId: string; windowId: number };
  generation: number;
  taskId: string;
  confirmed: boolean;
  listed: boolean;
  expiresAt: number;
  terminal: boolean;
  earlier: string[];
}

/** Original-document references for the HUD. These never authorize tab ownership or CDP. */
export class WindowsAskDisplay {
  private readonly entries = new Map<number, DisplayEntry>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private selectionRevision = 0;

  constructor(
    private readonly store: Store,
    private readonly changed: () => void,
  ) {}

  admit(scope: RunPageSelection, taskId: string): DisplayEntry | undefined {
    const { tabId, documentId, windowId } = scope;
    if (documentId === undefined || windowId === undefined || !this.ready()) return;
    if (this.entries.size >= MAX_TABS) {
      const first = this.entries.keys().next().value;
      if (first !== undefined) this.entries.delete(first);
    }
    const entry: DisplayEntry = {
      scope: { ...scope, documentId, windowId },
      taskId,
      generation: this.store.state.authorizationGeneration,
      confirmed: false,
      listed: false,
      terminal: false,
      earlier: [],
      expiresAt: Date.now() + UNLISTED_MS,
    };
    this.entries.set(tabId, entry);
    this.update();
    return entry;
  }

  async confirm(entry: DisplayEntry): Promise<boolean> {
    if (!(await this.check(entry))) return false;
    entry.confirmed = true;
    this.update();
    return true;
  }

  async runs(tabId: number, url: string, documentId: string | undefined): Promise<string[]> {
    const entry = this.entries.get(tabId);
    if (
      entry?.confirmed !== true ||
      entry.scope.documentId !== documentId ||
      entry.scope.url !== url ||
      !(await this.check(entry))
    )
      return [];
    return [entry.scope.runId, ...entry.earlier];
  }

  /** A reply in the original HUD may continue its display without granting page access again. */
  continuation(tabId: number, documentId: string | undefined, taskId: string, runId: string) {
    const entry = this.entries.get(tabId);
    if (
      entry?.confirmed !== true ||
      entry.scope.documentId !== documentId ||
      entry.taskId !== taskId ||
      entry.scope.runId !== runId ||
      !entry.terminal
    )
      return;
    return async (acceptedTask: string, nextRun: string): Promise<void> => {
      if (acceptedTask !== taskId || !(await this.check(entry))) return;
      const latest = this.store.state.runs.find((run) => run.runId === nextRun);
      if (latest !== undefined && (latest.taskId !== taskId || !latest.fromExtension)) return;
      this.entries.set(tabId, {
        ...entry,
        scope: { ...entry.scope, runId: nextRun },
        earlier: [runId, ...entry.earlier].slice(0, 7),
        listed: latest !== undefined,
        terminal: latest !== undefined && ENDED_RUN_STATUSES.includes(latest.status),
      });
      this.update();
    };
  }

  apply(runs: readonly RunView[]): void {
    let changed = false;
    for (const [tabId, entry] of this.entries) {
      const run = runs.find((run) => run.runId === entry.scope.runId);
      if (
        run === undefined
          ? entry.listed
          : run.taskId !== entry.taskId || !run.fromExtension || run.status === 'disconnected'
      ) {
        this.entries.delete(tabId);
        changed = true;
      } else if (run !== undefined) {
        const terminal = ENDED_RUN_STATUSES.includes(run.status);
        if (!entry.listed || (terminal && !entry.terminal)) {
          entry.listed = true;
          entry.terminal = terminal;
          if (entry.earlier.length === 0) entry.expiresAt = Date.now() + KEEP_MS;
          changed = true;
        }
      }
    }
    if (changed) this.update();
  }

  selectionWitness(): () => boolean {
    const revision = this.selectionRevision;
    return () => this.selectionRevision === revision;
  }

  activated(tabId: number, windowId: number): void {
    this.selectionRevision++;
    this.dropWhere((entry) => entry.scope.windowId === windowId && entry.scope.tabId !== tabId);
  }

  focused(windowId: number): void {
    this.selectionRevision++;
    this.dropWhere((entry) => entry.scope.windowId !== windowId);
  }

  withdraw(tabId?: number): void {
    this.selectionRevision++;
    this.dropWhere((entry) => tabId === undefined || entry.scope.tabId === tabId);
  }

  private dropWhere(drop: (entry: DisplayEntry) => boolean): void {
    let changed = false;
    for (const [tabId, entry] of this.entries)
      if (drop(entry)) {
        this.entries.delete(tabId);
        changed = true;
      }
    if (changed) this.update();
  }

  private ready(): boolean {
    const { connection, pairing } = this.store.state;
    return connection === 'ready' && pairing.state === 'paired';
  }

  private live(entry: DisplayEntry): boolean {
    return (
      this.ready() &&
      this.store.state.authorizationGeneration === entry.generation &&
      this.entries.get(entry.scope.tabId) === entry &&
      Date.now() < entry.expiresAt
    );
  }

  private async check(entry: DisplayEntry): Promise<boolean> {
    if (!this.live(entry)) return false;
    const { tabId, url, windowId, documentId } = entry.scope;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    const focused =
      tab?.id === tabId &&
      tab.active &&
      tab.windowId === windowId &&
      tab.url === url &&
      tab.pendingUrl === undefined &&
      (await chrome.windows.get(windowId).catch(() => undefined))?.focused === true;
    const page = focused && this.live(entry) ? await selectedPage(tabId, documentId) : undefined;
    const matches = focused && page?.visible === true && samePageSelection(page, entry.scope);
    if (!matches && this.entries.get(tabId) === entry) this.withdraw(tabId);
    return matches && this.live(entry);
  }

  private update(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    let earliest = Number.POSITIVE_INFINITY;
    for (const entry of this.entries.values()) earliest = Math.min(earliest, entry.expiresAt);
    if (Number.isFinite(earliest))
      this.timer = setTimeout(
        () => this.dropWhere((entry) => Date.now() >= entry.expiresAt),
        Math.max(1, earliest - Date.now()),
      );
    this.changed();
  }
}

export async function windowsTabRuns(
  display: WindowsAskDisplay,
  hidden: HiddenRuns,
  tabId: number,
  url: string,
  documentId: string | undefined,
): Promise<TabRuns> {
  const linked = await display.runs(tabId, url, documentId);
  return { linked, hidden: hidden.inTab(tabId), localOnly: true };
}
