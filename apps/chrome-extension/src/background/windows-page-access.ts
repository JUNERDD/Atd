import type { CaptureSelection, ShellFrameOf } from '../channel/protocol.ts';
import { samePageSelection, selectedPage, type SelectedPage } from '../messages/page-selection.ts';
import type { CdpTranslator } from './cdp/translator.ts';
import type { Ownership } from './ownership.ts';
import type { OwnedTabs } from './owned-tabs.ts';
import { failure, type PendingRequests } from './requests.ts';
import type { RunLinks, RunPageSelection } from './run-links.ts';
import type { Store } from './store.ts';
import { WindowsAskDisplay } from './windows-ask-display.ts';

export interface SelectedAuthority {
  document: string;
  live(): boolean;
  current(): Promise<boolean>;
}

interface AccessDeps {
  store: Store;
  links: RunLinks;
  requests: PendingRequests;
  owned: OwnedTabs;
  ownership: Ownership;
  translator: CdpTranslator;
  displayChanged?: () => void;
}

/** A Windows selection belongs to one accepted Ask, one tab and one top-level document. */
export class WindowsPageAccess {
  readonly display: WindowsAskDisplay;
  private readonly deps: AccessDeps;

  constructor(deps: AccessDeps) {
    this.deps = deps;
    this.display = new WindowsAskDisplay(deps.store, deps.displayChanged ?? (() => {}));
  }

  observeRevocation(): void {
    this.deps.store.subscribe((state, previous) => {
      if (
        previous.connection === 'ready' &&
        previous.pairing.state === 'paired' &&
        state.authorizationGeneration !== previous.authorizationGeneration
      )
        this.revokeAll();
    });
  }

  accepted(frame: ShellFrameOf<'ask.accepted'>): void {
    const { requestId, runId, taskId } = frame;
    const ask = this.deps.requests.take(requestId);
    if (ask === undefined) return;
    const answer = () =>
      ask.answer({ type: 'ask.status', requestId, state: 'accepted', taskId, runId });
    if (!this.ready() || (ask.withPage && ask.pageSelection === undefined)) {
      ask.answer(failure(requestId, 'failed'));
      return;
    }
    if (ask.pageSelection === undefined) {
      // Only a reply originating in a still-authorized original HUD can continue its display.
      void ask.continueDisplay?.(taskId, runId);
      answer();
      return;
    }

    const scope: RunPageSelection = {
      ...ask.pageSelection,
      requestId,
      runId,
      tabId: ask.tabId,
      ...(ask.pageDocument === undefined
        ? {}
        : { documentId: ask.pageDocument.id, windowId: ask.pageDocument.windowId }),
    };
    this.display.withdraw(ask.tabId);
    // An authenticated hand can follow on the next wire message. It must still prove this
    // document is current independently, and the previous owner loses authority immediately.
    if (this.deps.owned.get(ask.tabId) !== undefined) this.release(ask.tabId, false);
    this.deps.links.accepted(runId, ask.tabId, true, scope);
    const display = this.display.admit(scope, taskId);
    const confirmed =
      display === undefined
        ? this.current(scope).then((page) => page !== undefined)
        : this.display.confirm(display);
    void confirmed.then((page) => {
      if (page && this.ready()) answer();
      else {
        if (this.live(scope)) this.withdraw(ask.tabId);
        ask.answer(failure(requestId, 'failed'));
      }
    });
  }

  async current(scope: RunPageSelection): Promise<SelectedPage | undefined> {
    if (!this.live(scope)) return;
    const page = await selectedPage(scope.tabId, scope.documentId);
    if (this.live(scope) && samePageSelection(page, scope)) return page;
  }

  capture(scope: CaptureSelection): SelectedAuthority | undefined {
    const chosen = this.deps.links.selected(scope.runId, scope.tabId);
    if (chosen === undefined || chosen.url !== scope.url) return;
    const live = (): boolean => {
      const current = this.deps.owned.get(scope.tabId);
      return (
        this.live(chosen) &&
        current?.selection === chosen &&
        current.targetId === scope.targetId &&
        this.deps.owned.isActiveRun(scope.runId)
      );
    };
    if (!live()) return;
    return {
      document: chosen.document,
      live,
      current: async () => live() && (await this.current(chosen)) !== undefined && live(),
    };
  }

  withdraw(tabId: number): void {
    this.display.withdraw(tabId);
    this.deps.requests.revokePage(tabId);
    this.deps.links.revokePage(tabId);
    this.release(tabId);
  }

  revokeAll(): void {
    this.display.withdraw();
    this.deps.links.revokePage();
    for (const tabId of this.deps.owned.ownedTabIds()) this.release(tabId);
    this.deps.translator.visibilityChanged();
    this.deps.requests.failAll(this.ready() ? 'failed' : 'notConnected');
  }

  private release(tabId: number, notify = true): void {
    this.deps.translator.withdrawSelected(tabId);
    this.deps.ownership.release(tabId, 'detached', notify);
  }

  private live(scope: RunPageSelection): boolean {
    return this.ready() && this.deps.links.selected(scope.runId, scope.tabId) === scope;
  }

  private ready(): boolean {
    const { connection, pairing } = this.deps.store.state;
    return connection === 'ready' && pairing.state === 'paired';
  }
}
