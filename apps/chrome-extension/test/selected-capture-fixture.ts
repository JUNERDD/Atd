import assert from 'node:assert/strict';
import type { Debuggee } from '../src/background/cdp/debuggee.ts';
import type { CdpOutbound, CdpParams } from '../src/background/cdp/messages.ts';
import { SelectedCapture } from '../src/background/cdp/selected-capture.ts';
import { installSelectedScroll } from '../src/content/selected-scroll.ts';

export const url = 'https://page.example.invalid/selected';
export const selection = {
  tabId: 13,
  runId: 'fixture',
  targetId: 'owned',
  proof: 'b'.repeat(64),
  url,
};
export const documentA = 'd72fc460-ecf1-4f1f-9cbb-e41d1afd7e02';
export const documentB = '361ac132-a489-4c29-8625-1920a01c944a';

export function fixture(
  revision: () => string = () => 'loader',
  screenshot: () => Promise<object> = async () => ({ data: 'fixture' }),
  children: () => object[] = () => [],
) {
  const sent: { method: string; params: CdpParams }[] = [];
  const replies: CdpOutbound[] = [];
  const tabs = [13, 14];
  const debuggee = {
    async attach(tabId: number) {
      assert.equal(tabId, selection.tabId);
    },
    async targetInfo(tabId: number) {
      assert.equal(tabId, selection.tabId);
      return { targetId: selection.targetId, url };
    },
    async send(tabId: number, child: unknown, method: string, params: CdpParams) {
      assert.equal(tabId, selection.tabId);
      assert.equal(child, undefined);
      sent.push({ method, params });
      if (method === 'Page.enable') return {};
      if (method === 'Page.getFrameTree') {
        return { frameTree: { frame: { url, loaderId: revision() }, childFrames: children() } };
      }
      return screenshot();
    },
  } as unknown as Debuggee;
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      tabs: {
        sendMessage: async (tabId: number, request: unknown, options: unknown) => {
          assert.equal(tabId, selection.tabId);
          assert.deepEqual(options, { frameId: 0 });
          assert.deepEqual(request, { type: 'atd.selected-document', url });
          return { document: documentA, epoch: 0 };
        },
        get: async (id: number) => {
          assert.equal(id, selection.tabId);
          return { url, windowId: 2, active: true };
        },
      },
      windows: { get: async () => ({ focused: true }) },
    },
  });
  let settled = 0;
  let allowed = true;
  const capture = new SelectedCapture(
    { ...selection, deadline: Date.now() + 2500 },
    { debuggee, visibleTabs: () => tabs },
    { document: documentA, live: () => allowed, current: async () => allowed },
    (message) => replies.push(message),
    () => {
      settled++;
    },
  );
  return {
    capture,
    debuggee,
    sent,
    replies,
    tabs,
    settled: () => settled,
    revoke: () => {
      allowed = false;
    },
  };
}

export function installGuard(
  doc: Record<string, unknown>,
  win: Record<string, unknown> = {
    location: { href: url },
    frames: { length: 0 },
    addEventListener: () => {},
  },
) {
  let route:
    | ((message: unknown, sender: { id: string }, reply: (result: unknown) => void) => void)
    | undefined;
  const chromeFixture = globalThis.chrome;
  Object.defineProperty(chromeFixture, 'runtime', {
    configurable: true,
    value: {
      id: 'fixture-extension',
      onMessage: { addListener: (handler: typeof route) => (route = handler) },
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { visibilityState: 'visible', designMode: 'off', addEventListener: () => {}, ...doc },
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  installSelectedScroll();
  chromeFixture.tabs.sendMessage = async (_tab, message) =>
    new Promise((resolve) => {
      assert.ok(route);
      route(message, { id: 'fixture-extension' }, resolve);
    });
}
