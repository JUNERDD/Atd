import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { contentPort, event } from './chrome-fixture-port.ts';

const resolveDir = fileURLToPath(new URL('../src/background', import.meta.url));
const { outputFiles } = await build({
  stdin: {
    resolveDir,
    loader: 'ts',
    contents: `
      export { handleShellFrame } from './shell-frames.ts';
      export { listenToTabs } from './tab-events.ts';
      export { WindowsPageAccess } from './windows-page-access.ts';
      export { sendAsk } from './asks.ts';
      export { PendingRequests } from './requests.ts';
      export { Store } from './store.ts';
      export { OwnedTabs } from './owned-tabs.ts';
      export { Ownership } from './ownership.ts';
      export { Pairing } from './pairing.ts';
      export { RunLinks } from './run-links.ts';
      export { Surfaces } from './surfaces.ts';
      export { HiddenRuns } from './hidden-runs.ts';
      export { handleContentIntent } from './content-intents.ts';
      export { tabView } from './projection.ts';
      export { windowsTabRuns } from './windows-ask-display.ts';
      export { CdpTranslator } from './cdp/translator.ts';
    `,
  },
  platform: 'browser',
  bundle: true,
  format: 'esm',
  write: false,
  conditions: ['source'],
  define: { 'import.meta.env.MODE': JSON.stringify('dev') },
  plugins: [
    {
      name: 'workspace-typescript',
      setup(builder) {
        builder.onResolve({ filter: /\.js$/ }, ({ path, resolveDir }) => {
          if (!path.startsWith('.')) return;
          const source = resolve(resolveDir, path.replace(/\.js$/, '.ts'));
          return existsSync(source) ? { path: source } : undefined;
        });
      },
    },
  ],
});
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { platform: 'Win32', userAgent: 'Chrome/150' },
});
const {
  handleShellFrame,
  listenToTabs,
  WindowsPageAccess,
  sendAsk,
  PendingRequests,
  Store,
  OwnedTabs,
  Ownership,
  Pairing,
  RunLinks,
  Surfaces,
  HiddenRuns,
  handleContentIntent,
  tabView,
  windowsTabRuns,
  CdpTranslator,
} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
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
  const sent = (frame: unknown) => {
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
  };
  const tab = { id: 7, windowId: 1, url, title: 'Stale tab title', active: true };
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
  const links = new RunLinks(() => {});
  const owned = new OwnedTabs();
  const groups = { take: async () => {}, add: async () => {}, letGo: async () => {} };
  const ownership = new Ownership(
    owned,
    groups,
    { ensure: async () => {} },
    { clear: () => {} },
    sent,
    undefined,
    0,
    (scope: unknown) => windowsAccess.current(scope),
  );
  const translator = new CdpTranslator({
    send: sent,
    visibleTabs: () => owned.activeTabs(),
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
    },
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
      tab: () => assert.fail('Windows asked for the macOS HUD'),
      windowsTab: async (id: number, href: string, doc: string) => {
        const runs = await windowsTabRuns(windowsAccess.display, hidden, id, href, doc);
        return tabView(store.state, id, href, runs, null);
      },
    },
    {
      lostDocument: (tabId: number) => windowsAccess.display.withdraw(tabId),
      content: (tabId: number, intent: unknown, reply: unknown, origin: string, id: string) =>
        handleContentIntent(
          {
            store,
            requests,
            surfaces,
            hidden,
            forward: sent,
            display: windowsAccess.display,
            selectionWitness: () => windowsAccess.display.selectionWitness(),
          },
          tabId,
          intent,
          reply,
          origin,
          id,
        ),
    },
  );
  store.subscribe(() => surfaces.schedulePush());
  cleanups.add(() => windowsAccess.display.withdraw());
  await Promise.all([links.restore(), owned.restore(), translator.restoreCaptureReceipts()]);
  windowsAccess.revokeAll();
  windowsAccess.observeRevocation();
  const deps = {
    store,
    links,
    requests,
    ownership,
    pairing,
    translator,
    windowsAccess,
    channel: { send: sent },
    diagnostics: { setPaired: () => {}, forgetTab: () => {} },
    hidden,
  };
  listenToTabs({
    ...deps,
    owned,
    groups,
    booted: Promise.resolve(),
    surfaces,
  });
  const route = (frame: object) => handleShellFrame(deps, { v: 1, ...frame });
  const ask = (id = requestId, selected = documentA) =>
    sendAsk(
      {
        store,
        requests,
        forward: sent,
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
      (answer: unknown) => answers.push(answer),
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
  const navigate = (event: boolean) => {
    document = documentB;
    browserDocument = 'browser-document-B';
    epoch += 1;
    loaderId = 'loader-reloaded';
    if (event) onUpdated.emit(7, { status: 'loading' });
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
      chrome.windows.onFocusChanged.emit(-1);
    },
    background: () => {
      tab.active = false;
    },
  };
}
