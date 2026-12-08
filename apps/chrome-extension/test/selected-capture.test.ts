import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SelectedCapture } from '../src/background/cdp/selected-capture.ts';
import {
  documentA,
  documentB,
  fixture,
  installGuard,
  selection,
  url,
} from './selected-capture-fixture.ts';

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
  installGuard({ activeElement: password, body: {}, documentElement: {}, hasFocus: () => true });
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

test('the real top-frame guard admits Side Panel focus (hasFocus false) for capture and scroll', async () => {
  const { debuggee, replies } = fixture();
  const body = { getAttribute: () => null };
  const root = {
    clientWidth: 800,
    clientHeight: 600,
    scrollLeft: 0,
    scrollTop: 0,
    scrollBy: ({ top = 0 }) => (root.scrollTop += top),
  };
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ scrollSnapType: 'none' }),
  });
  installGuard({
    activeElement: body,
    body,
    documentElement: body,
    hasFocus: () => false,
    scrollingElement: root,
  });
  const selectionReply = await globalThis.chrome.tabs.sendMessage(
    selection.tabId,
    { type: 'atd.page-selection' },
    { frameId: 0 },
  );
  const liveDocument = (selectionReply as { document: string }).document;
  const makeCapture = () =>
    new SelectedCapture(
      { ...selection, deadline: Date.now() + 2500 },
      { debuggee, visibleTabs: () => [13] },
      { document: liveDocument, live: () => true, current: async () => true },
      (message) => replies.push(message),
    );
  await makeCapture().handle(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }));
  await makeCapture().handle(
    JSON.stringify({
      id: 2,
      method: 'Atd.scrollSelected',
      params: { direction: 'down', document: liveDocument, deadline: Date.now() + 2000 },
    }),
  );
  assert.deepEqual(replies, [
    { id: 1, result: { data: 'fixture', document: liveDocument } },
    { id: 2, result: { scroll: 'moved' } },
  ]);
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
