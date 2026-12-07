import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src/background', import.meta.url)),
    loader: 'ts',
    contents: `
      export { handlePanelIntent } from './panel-intents.ts';
      export { PanelPagePreparation } from './panel-page.ts';
      export { ContentInjector } from './inject.ts';
      export { PendingRequests } from './requests.ts';
      export { Store } from './store.ts';
      export { Pairing } from './pairing.ts';
      export { handleOptionsIntent } from './options-intents.ts';
      export { handleShellFrame } from './shell-frames.ts';
      export { ChunkJoiner, decodeShellMessage } from './frames.ts';
      export { panelView, optionsView, projectRuns, tabView } from './projection.ts';
      export { pageOf, siteOf } from '../panel/model.ts';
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
  handlePanelIntent,
  PanelPagePreparation,
  ContentInjector,
  PendingRequests,
  Store,
  Pairing,
  handleOptionsIntent,
  handleShellFrame,
  ChunkJoiner,
  decodeShellMessage,
  panelView,
  optionsView,
  projectRuns,
  tabView,
  pageOf,
  siteOf,
} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);

const browserDocument = '9bfbfef6-d9ae-4a31-8958-376c06ba6a0b';
const nextBrowserDocument = '4fb0462b-eece-4f02-9b29-4f2b2bd8d863';
const nonce = 'c85c1bfc-283f-45ab-b9ae-f748638d0b71';
const url = 'https://fixture.invalid/same';
const restricted = 'https://chromewebstore.google.com/index';
const contentFile = 'src/content/index.js';

function browser({ initialized = false, href = url } = {}) {
  let documentId = browserDocument;
  let active = true;
  let focused = true;
  const scripting: { target: object; files?: string[] }[] = [];
  const outgoing: any[] = [];
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      extension: { isAllowedFileSchemeAccess: async () => false },
      runtime: { getManifest: () => ({ content_scripts: [{ js: [contentFile] }] }) },
      storage: { local: { remove: async () => {}, set: async () => {} } },
      tabs: {
        get: async (id: number) => {
          assert.equal(id, 3);
          return { id, url: href, active, windowId: 9 };
        },
        sendMessage: async (tabId: number, message: object, options: { documentId?: string }) => {
          assert.equal(tabId, 3);
          assert.deepEqual(message, { type: 'atd.page-selection' });
          if (
            !initialized ||
            (options.documentId !== undefined && options.documentId !== documentId)
          )
            throw new Error('Receiving end does not exist');
          return { url: href, document: nonce, title: 'fixture' };
        },
      },
      windows: {
        get: async (windowId: number) => {
          assert.equal(windowId, 9);
          return { focused };
        },
      },
      scripting: {
        executeScript: async ({
          target,
          files,
          args,
        }: {
          target: { tabId: number; documentIds?: string[] };
          files?: string[];
          args?: unknown[];
        }) => {
          assert.equal(target.tabId, 3);
          scripting.push({ target, ...(files === undefined ? {} : { files }) });
          if (files === undefined) {
            assert.deepEqual(target, { tabId: 3, frameIds: [0] });
            return [{ documentId, frameId: 0, result: args?.[0] === href && active && focused }];
          }
          assert.deepEqual(files, [contentFile]);
          assert.deepEqual(target.documentIds, [documentId]);
          initialized = true;
          return [{ documentId, frameId: 0 }];
        },
      },
    },
  });
  const store = new Store();
  const pairing = new Pairing(store, () => true);
  store.update({ connection: 'ready' });
  const pair = (secret: string) =>
    pairing.onState({ v: 1, t: 'pair.state', state: 'paired', secret });
  pair('initial-fixture-secret');
  const injector = new ContentInjector({});
  const deps = {
    store,
    pairing,
    pages: new PanelPagePreparation(store, injector),
    requests: new PendingRequests(),
    forward: (frame: object) => {
      outgoing.push(frame);
      return true;
    },
  };
  const prepare = (ticket?: string) => {
    const reply = Promise.withResolvers<any>();
    handlePanelIntent(
      deps,
      { type: 'page.prepare', requestId: 'prepare', tabId: 3, url: href, ticket },
      (status: object) => {
        reply.resolve(status);
        return true;
      },
    );
    return reply.promise;
  };
  const ask = (includePage: boolean, pageSelection?: object) => {
    const statuses: any[] = [];
    handlePanelIntent(
      deps,
      { type: 'ask', requestId: 'ask', tabId: 3, text: 'test', includePage, pageSelection },
      (status: object) => {
        statuses.push(status);
        return true;
      },
    );
    return statuses;
  };
  return {
    prepare,
    ask,
    deps,
    outgoing,
    scripting,
    reload: () => {
      documentId = nextBrowserDocument;
      initialized = false;
    },
    unpair: () => pairing.onUnpaired(),
    pair,
    background: () => {
      active = false;
    },
    unfocus: () => {
      focused = false;
    },
  };
}

test('an initialized page attaches by its selected nonce through the real panel Ask handler', async () => {
  const chrome = browser({ initialized: true });
  chrome.ask(true, { url, document: nonce });
  await setImmediate();
  assert.equal(chrome.outgoing[0].url, url);
  assert.equal(chrome.outgoing[0].title, 'fixture');
  assert.deepEqual(chrome.scripting, []);
});

test('a missing listener is initialized only after explicit confirmation of the browser document', async () => {
  const chrome = browser();
  const stale = chrome.ask(true);
  await setImmediate();
  assert.equal(stale[0].reason, 'pageChanged');
  assert.deepEqual(chrome.outgoing, []);
  assert.deepEqual(chrome.scripting, []);

  const candidate = await chrome.prepare();
  assert.equal(candidate.state, 'confirm');
  assert.deepEqual(chrome.scripting, [{ target: { tabId: 3, frameIds: [0] } }]);
  const ready = await chrome.prepare(candidate.ticket);
  assert.equal(ready.state, 'attached');
  assert.deepEqual(ready.selection, { url, document: nonce });
  assert.deepEqual(
    chrome.scripting.filter(({ files }) => files !== undefined),
    [{ target: { tabId: 3, documentIds: [browserDocument] }, files: [contentFile] }],
  );
  assert.deepEqual(chrome.outgoing, []);
  chrome.ask(true, ready.selection);
  await setImmediate();
  assert.equal(chrome.outgoing[0].url, url);
});

test('restricted pages refuse selection without scripting and still support a text-only Ask', async () => {
  const chrome = browser({ href: restricted });
  assert.equal((await chrome.prepare()).state, 'unavailable');
  assert.deepEqual(chrome.scripting, []);
  chrome.ask(false);
  await setImmediate();
  assert.equal(chrome.outgoing[0].t, 'ask');
  assert.equal(chrome.outgoing[0].url, '');
  assert.equal(chrome.outgoing[0].title, '');
  assert.equal(chrome.outgoing[0].tabId, 0);
  assert.equal(chrome.outgoing[0].ownInput, undefined);
});

for (const change of ['reload', 're-pair', 'background', 'unfocus'] as const) {
  test(`confirmation refuses a changed document or approval after ${change}`, async () => {
    const chrome = browser();
    const candidate = await chrome.prepare();
    assert.equal(candidate.state, 'confirm');
    if (change === 're-pair') {
      chrome.unpair();
      chrome.pair('replacement-fixture-secret');
    } else chrome[change]();
    assert.equal((await chrome.prepare(candidate.ticket)).state, 'unavailable');
    assert.equal(
      chrome.scripting.some(({ files }) => files !== undefined),
      false,
    );
    assert.deepEqual(chrome.outgoing, []);
  });
}

test('Windows ignores durable site access while applying welcome and live language and glow preferences', () => {
  const chrome = browser();
  const { deps } = chrome;
  const dependencies = {
    ...deps,
    channel: { resetBackoff: () => {} },
    translator: { replayCaptureReceipts: () => {} },
    diagnostics: { setPaired: () => {} },
    selfReload: { welcomed: async () => {} },
  };
  const shell = (frame: object) => {
    const decoded = decodeShellMessage({ v: 1, ...frame }, new ChunkJoiner());
    assert.ok(decoded);
    handleShellFrame(dependencies, decoded);
  };
  shell({
    t: 'welcome',
    installationId: 'fixture',
    appVersion: 'fixture',
    paired: true,
    hostState: 'ready',
    sites: ['https://fixture.invalid'],
    prefs: { language: 'en', glowEffects: false },
  });
  assert.deepEqual(panelView(deps.store.state, 'Chrome').prefs, {
    language: 'en',
    glowEffects: false,
  });
  shell({ t: 'prefs', language: 'zh-CN', glowEffects: false });
  assert.deepEqual(panelView(deps.store.state, 'Chrome').prefs, {
    language: 'zh-CN',
    glowEffects: false,
  });
  const tab = tabView(deps.store.state, 3, url, { linked: [], hidden: new Set() }, null);
  assert.deepEqual(tab.prefs, { language: 'zh-CN', glowEffects: false });
  assert.equal(tab.site, null);
  shell({ t: 'sites', origins: ['https://fixture.invalid'] });
  const permission = { type: 'site.set', origin: 'https://fixture.invalid', allowed: true };
  handlePanelIntent(deps, permission, () => true);
  handleOptionsIntent(deps, permission);
  assert.deepEqual(chrome.outgoing, []);
  assert.deepEqual(optionsView(deps.store.state, 'Chrome', null).sites, []);
  assert.equal(siteOf(panelView(deps.store.state, 'Chrome'), pageOf({ id: 3, url })), null);

  deps.store.update({
    runs: [
      {
        requests: [
          { requestId: 'site', kind: 'confirmation', access: { persistence: 'saved' } },
          { requestId: 'document', kind: 'confirmation' },
        ],
      },
    ],
  });
  assert.deepEqual(
    projectRuns(deps.store.state)[0].requests.map(
      ({ requestId }: { requestId: string }) => requestId,
    ),
    ['document'],
  );
});
