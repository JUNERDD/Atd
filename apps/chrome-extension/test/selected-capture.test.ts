import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Debuggee } from '../src/background/cdp/debuggee.ts';
import type { CdpOutbound, CdpParams } from '../src/background/cdp/messages.ts';
import { installSelectedScroll } from '../src/content/selected-scroll.ts';
import { SelectedCapture } from '../src/background/cdp/selected-capture.ts';

const url = 'https://page.example.invalid/selected';
const selection = { tabId: 13, runId: 'fixture', targetId: 'owned', proof: 'b'.repeat(64), url };

const documentA = 'd72fc460-ecf1-4f1f-9cbb-e41d1afd7e02';
const documentB = '361ac132-a489-4c29-8625-1920a01c944a';

function fixture(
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
    sent,
    replies,
    tabs,
    settled: () => settled,
    revoke: () => {
      allowed = false;
    },
  };
}

test('a selected capture sends one bounded screenshot for its top-level document', async () => {
  const { capture, sent, replies } = fixture();
  await capture.handle(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: {} }));
  assert.deepEqual(sent, [
    { method: 'Page.enable', params: {} },
    { method: 'Page.getFrameTree', params: {} },
    {
      method: 'Page.captureScreenshot',
      params: { format: 'jpeg', quality: 58, fromSurface: true, captureBeyondViewport: false },
    },
    { method: 'Page.getFrameTree', params: {} },
  ]);
  assert.deepEqual(replies, [{ id: 1, result: { data: 'fixture', document: documentA } }]);
  await capture.handle(JSON.stringify({ id: 2, method: 'Page.captureScreenshot' }));
  assert.equal(replies.length, 1);
});

test('arbitrary CDP, a routed session, or caller crop parameters are refused', async () => {
  for (const command of [
    { method: 'Runtime.evaluate', params: { expression: '1' } },
    { method: 'Page.captureScreenshot', sessionId: 'other' },
    { method: 'Page.captureScreenshot', params: { captureBeyondViewport: true } },
  ]) {
    const { capture, sent, replies } = fixture();
    await capture.handle(JSON.stringify({ id: 1, ...command }));
    assert.deepEqual(sent, []);
    assert.match(JSON.stringify(replies), /error/);
  }
});

test('a changed or removed page yields no screenshot to the shell', async () => {
  let version = 0;
  const navigated = fixture(() => String(version++));
  await navigated.capture.handle(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }));
  assert.match(JSON.stringify(navigated.replies), /error/);
  assert.doesNotMatch(JSON.stringify(navigated.replies), /fixture/);

  const released = fixture();
  released.tabs.shift();
  released.capture.reconcile();
  await released.capture.handle(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }));
  assert.deepEqual(released.replies, []);
  assert.deepEqual(released.sent, []);
});

test('close with a screenshot in flight waits for completion before acknowledging stop', async () => {
  const dispatched = Promise.withResolvers<void>();
  const image = Promise.withResolvers<object>();
  const { capture, replies, settled } = fixture(undefined, () => {
    dispatched.resolve();
    return image.promise;
  });
  const pending = capture.handle(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }));
  await dispatched.promise;
  capture.close();
  assert.equal(settled(), 0);
  assert.equal(capture.usedTab(), selection.tabId);
  image.resolve({ data: 'must not be exported after cancellation' });
  await pending;
  assert.deepEqual(replies, []);
  assert.equal(settled(), 1);
  capture.close();
  assert.equal(settled(), 1);
});

test('a lost debugger command does not prove that its screenshot stopped', async () => {
  const dispatched = Promise.withResolvers<void>();
  const image = Promise.withResolvers<object>();
  const { capture, replies, settled } = fixture(undefined, () => {
    dispatched.resolve();
    return image.promise;
  });
  const pending = capture.handle(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }));
  await dispatched.promise;
  capture.close();
  image.reject(new Error('Debugger detached'));
  await pending;
  assert.deepEqual(replies, []);
  assert.equal(settled(), 0);
  assert.equal(capture.pending(), true);
});

test('a named scroll goes only to the selected top-frame content handler', async () => {
  const { capture, sent, replies, settled } = fixture();
  const document = 'd72fc460-ecf1-4f1f-9cbb-e41d1afd7e02';
  const deadline = Date.now() + 1000;
  const messages: unknown[] = [];
  chrome.tabs.sendMessage = async (tab, message, options) => {
    if (message.type === 'atd.selected-document') return { document, epoch: 0 };
    messages.push([tab, message, options]);
    return { scroll: 'moved' };
  };
  await capture.handle(
    JSON.stringify({
      id: 1,
      method: 'Atd.scrollSelected',
      params: { direction: 'down', document, deadline },
    }),
  );
  assert.deepEqual(sent, []);
  assert.deepEqual(messages, [
    [
      selection.tabId,
      {
        type: 'atd.selected-scroll',
        url,
        direction: 'down',
        document,
        deadline,
      },
      { frameId: 0 },
    ],
  ]);
  assert.deepEqual(replies, [{ id: 1, result: { scroll: 'moved' } }]);
  assert.equal(settled(), 1);
});

test('the real top-frame guard refuses a focused password control before any pixels', async () => {
  const { capture, sent, replies } = fixture();
  const password = {
    type: 'password',
    get value(): never {
      throw new Error('must not read input values');
    },
  };
  let route:
    | ((message: unknown, sender: { id: string }, reply: (result: unknown) => void) => void)
    | undefined;
  const chromeFixture = globalThis.chrome;
  Object.defineProperty(chromeFixture, 'runtime', {
    configurable: true,
    value: {
      id: 'fixture-extension',
      onMessage: {
        addListener: (handler: typeof route) => {
          route = handler;
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      activeElement: password,
      body: {},
      documentElement: {},
      hasFocus: () => true,
      visibilityState: 'visible',
      designMode: 'off',
      addEventListener: () => {},
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { href: url }, addEventListener: () => {} },
  });
  installSelectedScroll();
  chromeFixture.tabs.sendMessage = async (_tab, message) =>
    new Promise((resolve) => {
      assert.ok(route);
      route(message, { id: 'fixture-extension' }, resolve);
    });
  await capture.handle(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }));
  assert.deepEqual(
    sent.map((item) => item.method),
    ['Page.enable', 'Page.getFrameTree'],
  );
  assert.deepEqual(
    replies.map((item) => 'error' in item),
    [true],
  );
});

test('a new document at the same URL discards already returned pixels', async () => {
  const { capture, sent, replies } = fixture();
  let guard = 0;
  chrome.tabs.sendMessage = async () => ({
    document: guard++ === 0 ? documentA : documentB,
    epoch: 0,
  });
  await capture.handle(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }));
  assert.ok(sent.some((item) => item.method === 'Page.captureScreenshot'));
  assert.deepEqual(
    replies.map((item) => 'error' in item),
    [true],
  );
  assert.doesNotMatch(JSON.stringify(replies), /fixture/);
});

test('loss of the content guard after dispatch discards already returned pixels', async () => {
  const { capture, sent, replies } = fixture();
  let guard = 0;
  chrome.tabs.sendMessage = async () =>
    guard++ === 0 ? { document: documentA, epoch: 0 } : { refused: true };
  await capture.handle(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }));
  assert.ok(sent.some((item) => item.method === 'Page.captureScreenshot'));
  assert.deepEqual(
    replies.map((item) => 'error' in item),
    [true],
  );
});

test('a capture expiring during its preflight never sends a screenshot', async (t) => {
  const clock = t.mock.method(Date, 'now', () => 100_000);
  const { capture, sent, replies } = fixture();
  chrome.tabs.sendMessage = async () => {
    clock.mock.mockImplementation(() => 102_500);
    return { document: documentA, epoch: 0 };
  };
  await capture.handle(JSON.stringify({ id: 8, method: 'Page.captureScreenshot' }));
  assert.equal(
    sent.some(({ method }) => method === 'Page.captureScreenshot'),
    false,
  );
  assert.ok('error' in replies[0]);
});

test('a capture completing after its deadline releases the lease without exporting pixels', async (t) => {
  const clock = t.mock.method(Date, 'now', () => 100_000);
  const { capture, replies, settled } = fixture(undefined, async () => {
    clock.mock.mockImplementation(() => 102_501);
    return { data: 'expired pixels' };
  });
  await capture.handle(JSON.stringify({ id: 9, method: 'Page.captureScreenshot' }));
  assert.ok('error' in replies[0]);
  assert.doesNotMatch(JSON.stringify(replies), /expired pixels/);
  assert.equal(settled(), 1);
});

test('a selected document with an embedded frame refuses capture before dispatch', async () => {
  const { capture, sent, replies } = fixture(undefined, undefined, () => [{ frame: {} }]);
  await capture.handle(JSON.stringify({ id: 10, method: 'Page.captureScreenshot' }));
  assert.equal(
    sent.some(({ method }) => method === 'Page.captureScreenshot'),
    false,
  );
  assert.ok('error' in replies[0]);
});

test('a child frame appearing and disappearing during capture invalidates the pixels', async () => {
  const issued = Promise.withResolvers<void>();
  const image = Promise.withResolvers<object>();
  const { capture, replies, settled } = fixture(undefined, async () => {
    issued.resolve();
    return image.promise;
  });
  const done = capture.handle(JSON.stringify({ id: 11, method: 'Page.captureScreenshot' }));
  await issued.promise;
  capture.frameEvent(selection.tabId, 'Page.frameAttached');
  capture.frameEvent(selection.tabId, 'Page.frameDetached');
  image.resolve({ data: 'transient document pixels' });
  await done;
  assert.ok('error' in replies[0]);
  assert.doesNotMatch(JSON.stringify(replies), /transient document pixels/);
  assert.equal(settled(), 1);
});
