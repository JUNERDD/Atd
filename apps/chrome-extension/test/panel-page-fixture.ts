import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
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
      export { Surfaces } from './surfaces.ts';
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
  Surfaces,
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
  let beforeDocument = async () => {};
  const scripting: { target: object; files?: string[] }[] = [];
  const outgoing: any[] = [];
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      extension: { isAllowedFileSchemeAccess: async () => false },
      runtime: {
        id: 'fixture-extension',
        getURL: (path: string) => `chrome-extension://fixture-extension/${path}`,
        getManifest: () => ({ content_scripts: [{ js: [contentFile] }] }),
      },
      storage: { local: { remove: async () => {}, set: async () => {} } },
      tabs: {
        get: async (id: number) => {
          assert.equal(id, 3);
          return { id, url: href, active, windowId: 9 };
        },
        sendMessage: async (tabId: number, message: object, options: { documentId?: string }) => {
          assert.equal(tabId, 3);
          await beforeDocument();
          assert.deepEqual(message, { type: 'atd.page-selection' });
          if (
            !initialized ||
            (options.documentId !== undefined && options.documentId !== documentId)
          )
            throw new Error('Receiving end does not exist');
          return { url: href, document: nonce, title: 'fixture', visible: true };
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
  const injector = new ContentInjector({
    contentDocumentId: () => (initialized ? documentId : undefined),
  });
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
      {
        type: 'page.prepare',
        requestId: 'prepare',
        tabId: 3,
        url: href,
        ticket,
        pageAuthorization: store.pageAuthorization(),
      },
      (status: object) => {
        reply.resolve(status);
        return true;
      },
    );
    return reply.promise;
  };
  const ask = (
    includePage: boolean,
    pageSelection?: object,
    pageAuthorization = store.pageAuthorization(),
    text = 'test',
  ) => {
    const statuses: any[] = [];
    handlePanelIntent(
      deps,
      {
        type: 'ask',
        requestId: 'ask',
        tabId: 3,
        text,
        includePage,
        pageSelection,
        pageAuthorization,
      },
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
    beforeDocument: (hook: typeof beforeDocument) => {
      beforeDocument = hook;
    },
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

export {
  browser,
  browserDocument,
  nonce,
  url,
  restricted,
  contentFile,
  Surfaces,
  handlePanelIntent,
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
};
