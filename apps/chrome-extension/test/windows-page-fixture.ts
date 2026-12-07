import assert from 'node:assert/strict';
import { afterEach } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { sendAsk } from '../src/background/asks.ts';
import type { Debuggee } from '../src/background/cdp/debuggee.ts';
import { CdpTranslator } from '../src/background/cdp/translator.ts';
import { handleContentIntent, type ContentIntentDeps } from '../src/background/content-intents.ts';
import { HiddenRuns } from '../src/background/hidden-runs.ts';
import type { ContentInjector } from '../src/background/inject.ts';
import type { NativeChannel, OutboundFrame } from '../src/background/native.ts';
import { OwnedTabs } from '../src/background/owned-tabs.ts';
import { Ownership } from '../src/background/ownership.ts';
import { Pairing } from '../src/background/pairing.ts';
import type { Pointers } from '../src/background/pointer.ts';
import { tabView } from '../src/background/projection.ts';
import { PendingRequests } from '../src/background/requests.ts';
import { RunLinks } from '../src/background/run-links.ts';
import type { SelfReload } from '../src/background/self-reload.ts';
import { handleShellFrame, type ShellFrameDeps } from '../src/background/shell-frames.ts';
import { Store } from '../src/background/store.ts';
import { Surfaces, type ContentIntent, type ContentReply } from '../src/background/surfaces.ts';
import { listenToTabs } from '../src/background/tab-events.ts';
import type { TabGroups } from '../src/background/tab-group.ts';
import { windowsTabRuns } from '../src/background/windows-ask-display.ts';
import { WindowsPageAccess } from '../src/background/windows-page-access.ts';
import type { ShellFrame } from '../src/channel/protocol.ts';
import type { DiagRecorder } from '../src/diagnostics/recorder.ts';
import { createPlatformPolicy, extensionEnvironment } from '../src/platform.ts';
import { contentPort, event } from './chrome-fixture-port.ts';

export const windowsPolicy = createPlatformPolicy(
  extensionEnvironment({ platform: 'Win32', userAgent: 'Chrome/150' }),
);

export const url = 'https://fixture.invalid/selected';
export const requestId = 'request-selected';
export const documentA = 'f397998e-1400-453c-8bf9-9acd4f6fbeda';
export const documentB = '39fbce2c-1b89-4d89-9ee4-6675be5aafe4';
const selection = { tabId: 7, runId: 'approved', targetId: 'selected', url, proof: 'b'.repeat(64) };

const cleanups = new Set<() => void>();
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups.clear();
});

export async function fixture(session: Record<string, unknown> = {}, image = 'selected-pixels') {
  let document = documentA;
  let browserDocument = 'browser-document-A';
  let focused = true;
  let epoch = 0;
  let loaderId = 'loader-selected';
  const ops: string[] = [];
  const frames: any[] = [];
  const answers: any[] = [];
  const sent = (frame: OutboundFrame) => {
    frames.push(frame);
    return true;
  };
  let delayRead = async (_phase: 'tab' | 'document') => {};
  let scroll = () => Promise.resolve({ scroll: 'moved' });
  const popup = {
    id: 8,
    openerTabId: 7,
    windowId: 1,
    url: 'https://private.invalid/',
    title: 'Private popup',
  } as chrome.tabs.Tab;
  const tab = {
    id: 7,
    windowId: 1,
    url,
    title: 'Stale tab title',
    active: true,
  } as chrome.tabs.Tab;
  const onCreated = event();
  const onUpdated = event();
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: { id: 'fixture-extension' },
      storage: {
        session: {
          get: async (key: string) => ({ [key]: structuredClone(session[key]) }),
          set: async (fields: Record<string, unknown>) =>
            Object.assign(session, structuredClone(fields)),
        },
        local: { remove: async () => {}, set: async () => {} },
      },
      tabs: {
        get: async (id: number) => {
          await delayRead('tab');
          return id === 7 ? tab : popup;
        },
        sendMessage: async (id: number, msg: { type: string }, route: unknown) => {
          assert.equal(id, 7);
          if (msg.type === 'atd.page-selection') {
            await delayRead('document');
            if ((route as { documentId?: string }).documentId !== browserDocument)
              throw new Error('No such document');
            return { document, url, title: 'Selected document only', visible: true };
          }
          if (msg.type === 'atd.selected-document') return { document, epoch };
          if (msg.type === 'atd.selected-scroll') {
            ops.push('scroll');
            return scroll();
          }
          assert.fail('unexpected message');
        },
        onCreated,
        onUpdated,
        onRemoved: event(),
        onActivated: event(),
        onReplaced: event(),
        onAttached: event(),
      },
      windows: { get: async () => ({ focused }), onFocusChanged: event() },
      tabGroups: { onRemoved: event() },
      debugger: { getTargets: async () => [{ tabId: 7, type: 'page', id: 'selected' }] },
    },
  });
  const store = new Store();
  const pairing = new Pairing(store, sent);
  store.update({
    connection: 'ready',
    pairing: { state: 'paired' },
    prefs: { language: 'en', glowEffects: true },
  });
  const requests = new PendingRequests();
  const links = new RunLinks(() => {}, windowsPolicy);
  const owned = new OwnedTabs();
  const groups = {
    take: async () => {},
    add: async () => {},
    letGo: async () => {},
  } as unknown as TabGroups;
  const ownership = new Ownership({
    owned,
    groups,
    injector: { ensure: async () => true } as unknown as ContentInjector,
    pointers: { clear: () => {} } as unknown as Pointers,
    send: sent,
    policy: windowsPolicy,
    targetRetryMs: 0,
    currentPage: (scope) => windowsAccess.current(scope),
  });
  const translator = new CdpTranslator({
    send: sent,
    visibleTabs: () => owned.activeTabs(),
    openTab: async () => assert.fail('Windows opened a tab'),
    closeTab: async () => {},
    version: async () => '150.0.0.0',
    debuggee: {
      attach: async () => {
        ops.push('attach');
      },
      targetInfo: async () => ({ targetId: 'selected', url }),
      send: async (_tab: number, _child: unknown, method: string) => {
        ops.push(method);
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { url, loaderId } } };
        if (method === 'Page.captureScreenshot') return { data: image };
        return {};
      },
      attachedTabs: () => [],
    } as unknown as Debuggee,
  });
  const windowsAccess = new WindowsPageAccess({
    store,
    links,
    owned,
    ownership,
    requests,
    translator,
    displayChanged: () => surfaces.schedulePush(),
  });
  const hidden = new HiddenRuns(() => surfaces.schedulePush());
  const surfaces = new Surfaces(
    {
      panel: () => assert.fail('Windows fixture requested panel view'),
      options: () => assert.fail('Windows fixture requested options view'),
      tab: () => assert.fail('Windows asked for the macOS HUD'),
      windowsTab: async (id: number, href: string, doc: string | undefined) => {
        const runs = await windowsTabRuns(windowsAccess.display, hidden, id, href, doc);
        return tabView(store.state, id, href, runs, null, windowsPolicy);
      },
    },
    {
      lostDocument: (tabId: number) => windowsAccess.withdraw(tabId),
      content: (
        tabId: number,
        intent: ContentIntent,
        reply: ContentReply,
        origin: string | undefined,
        id: string | undefined,
      ) =>
        handleContentIntent(
          {
            store,
            requests,
            surfaces,
            hidden,
            forward: sent,
            toShell: sent,
            ownership,
            followUps: {} as ContentIntentDeps['followUps'],
            diagnostics: {} as DiagRecorder,
            shownRun: () => null,
            display: windowsAccess.display,
            selectionWitness: () => windowsAccess.display.selectionWitness(),
            policy: windowsPolicy,
          },
          tabId,
          intent,
          reply,
          origin,
          id,
        ),
      invalidContent: () => {},
      panel: () => {},
      options: () => {},
      pageOpened: () => {},
    },
    windowsPolicy,
  );
  store.subscribe(() => surfaces.schedulePush());
  cleanups.add(() => windowsAccess.display.withdraw());
  await Promise.all([links.restore(), owned.restore(), translator.restoreCaptureReceipts()]);
  windowsAccess.revokeAll();
  windowsAccess.observeRevocation();
  const deps: ShellFrameDeps = {
    store,
    links,
    requests,
    ownership,
    pairing,
    pointers: { apply: () => {} } as unknown as Pointers,
    translator,
    windowsAccess,
    channel: { send: sent } as unknown as NativeChannel,
    diagnostics: { setPaired: () => {}, forgetTab: () => {} } as unknown as DiagRecorder,
    hidden,
    followUps: {} as ShellFrameDeps['followUps'],
    selfReload: {} as SelfReload,
    policy: windowsPolicy,
  };
  listenToTabs({
    ...deps,
    owned,
    groups,
    booted: Promise.resolve(),
    surfaces,
    policy: windowsPolicy,
  });
  const route = (frame: object) => handleShellFrame(deps, { v: 1, ...frame } as ShellFrame);
  const ask = (id = requestId, selected = documentA) =>
    sendAsk(
      {
        store,
        requests,
        forward: sent,
        policy: windowsPolicy,
        selectionWitness: () => windowsAccess.display.selectionWitness(),
      },
      {
        from: 'panel',
        requestId: id,
        tabId: 7,
        text: 'fixture',
        includePage: true,
        pageSelection: { document: selected, url },
        documentId: selected === documentB ? 'browser-document-B' : 'browser-document-A',
      },
      (answer: unknown) => {
        answers.push(answer);
        return true;
      },
    );
  const accept = (id = requestId, runId = selection.runId) =>
    route({ t: 'ask.accepted', requestId: id, runId, taskId: 'task' });
  const hand = (runId = selection.runId) => route({ t: 'tab.hand', runId, tabId: 7 });
  const operation = (conn: string, method = 'Page.captureScreenshot', params = {}, scope = {}) => {
    route({
      t: 'cdp.open',
      conn,
      selection: { ...selection, deadline: Date.now() + 3000, ...scope },
    });
    route({ t: 'cdp', conn, msg: JSON.stringify({ id: 1, method, params }) });
  };
  const open = async () => {
    await ask();
    accept();
    hand();
    await setImmediate();
  };
  const navigate = (emitEvent: boolean) => {
    document = documentB;
    browserDocument = 'browser-document-B';
    epoch += 1;
    loaderId = 'loader-reloaded';
    if (emitEvent) onUpdated.emit(7, { status: 'loading' });
  };
  const content = () => contentPort(surfaces, tab, browserDocument);
  return {
    content,
    windowsAccess,
    store,
    links,
    session,
    ask,
    accept,
    hand,
    open,
    route,
    operation,
    navigate,
    owned,
    ownership,
    frames,
    answers,
    ops,
    onCreated,
    popup,
    delayRead: (fn: typeof delayRead) => {
      delayRead = fn;
    },
    delayScroll: (fn: typeof scroll) => {
      scroll = fn;
    },
    loseFocus: () => {
      epoch++;
    },
    unfocus: () => {
      focused = false;
      (chrome.windows.onFocusChanged as unknown as { emit: (...args: unknown[]) => void }).emit(-1);
    },
    background: () => {
      tab.active = false;
    },
  };
}
