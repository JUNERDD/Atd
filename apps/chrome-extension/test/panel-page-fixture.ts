import assert from 'node:assert/strict';
import { ChunkJoiner, decodeShellMessage } from '../src/background/frames.ts';
import { ContentInjector } from '../src/background/inject.ts';
import { handleOptionsIntent } from '../src/background/options-intents.ts';
import { Pairing } from '../src/background/pairing.ts';
import { handlePanelIntent } from '../src/background/panel-intents.ts';
import { PanelPagePreparation } from '../src/background/panel-page.ts';
import { optionsView, panelView, projectRuns, tabView } from '../src/background/projection.ts';
import { PendingRequests } from '../src/background/requests.ts';
import { handleShellFrame } from '../src/background/shell-frames.ts';
import { Store } from '../src/background/store.ts';
import { Surfaces } from '../src/background/surfaces.ts';
import { pageOf, siteOf } from '../src/panel/model.ts';
import { createPlatformPolicy, extensionEnvironment } from '../src/platform.ts';

const windowsPolicy = createPlatformPolicy(
  extensionEnvironment({ platform: 'Win32', userAgent: 'Chrome/150' }),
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
  } as unknown as Surfaces);
  const deps = {
    store,
    pairing,
    pages: new PanelPagePreparation(store, injector),
    requests: new PendingRequests(),
    policy: windowsPolicy,
    forward: (frame: object) => {
      outgoing.push(frame);
      return true;
    },
  };
  const prepare = (ticket?: string) => {
    const reply = Promise.withResolvers<any>();
    handlePanelIntent(
      deps as unknown as Parameters<typeof handlePanelIntent>[0],
      {
        type: 'page.prepare',
        requestId: 'prepare',
        tabId: 3,
        url: href,
        ...(ticket === undefined ? {} : { ticket }),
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
    pageSelection?: { url: string; document: string },
    pageAuthorization = store.pageAuthorization(),
    text = 'test',
  ) => {
    const statuses: any[] = [];
    handlePanelIntent(
      deps as unknown as Parameters<typeof handlePanelIntent>[0],
      {
        type: 'ask',
        requestId: 'ask',
        tabId: 3,
        text,
        includePage,
        ...(pageSelection === undefined ? {} : { pageSelection }),
        ...(pageAuthorization === undefined ? {} : { pageAuthorization }),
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
  windowsPolicy,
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
